/**
 * 검색 서비스: 제품 필터 → (벡터 ∥ BM25 독립 실행) → RRF 융합 → 상태 판정.
 * 설정은 모두 RetrievalConfig(retrieval.config.json)에서 받으며 코드에 상수를 두지 않는다.
 * 후보가 부족해도 무관한 청크로 채우지 않고, 필터 결과가 비어도 다른 제품 자료로 대체하지 않는다.
 */
import type { RetrievalConfig } from '../config';
import { checkMetaCompatibility, type EmbeddingConfig } from '../embedding/config';
import type { Chunk, Product, VectorStore } from '../types';
import { buildBm25Index, searchBm25, type Bm25Hit, type Bm25Index } from './bm25';
import { filterCandidates, isUsableChunk, type Eligibility } from './filter';
import { rrfFuse } from './fusion';
import { extractErrorCodes } from './tokenize';
import type {
  QueryEmbedder,
  RetrievalDiagnostics,
  RetrievalReason,
  RetrievalResult,
  RetrievalStatus,
  RetrievalWarning,
  RetrievedChunk,
  SearchMode,
  SearchOptions,
} from './types';
import { vectorSearch, VectorSearchError, type VectorHit, type VectorSearchResult } from './vector';

export interface RetrievalDataset {
  products: readonly Product[];
  chunks: readonly Chunk[];
  vectors: VectorStore;
}

export interface RetrievalServiceDeps {
  dataset: RetrievalDataset;
  embedder: QueryEmbedder;
  retrieval: RetrievalConfig;
  embedding: EmbeddingConfig;
  /** 개발 하니스 전용. 생략하면 공개 데이터 규칙(public). */
  eligibility?: Eligibility;
}

const MESSAGES: Record<string, string> = {
  planned: '이 제품은 아직 지원 예정이라 검색할 수 없습니다.',
  on_hold: '이 제품은 현재 준비 중이라 검색할 수 없습니다.',
  unknown_product: '등록되지 않은 제품입니다.',
  no_candidates: '선택한 제품에 사용할 수 있는 자료가 없습니다.',
  empty_query: '질문이 비어 있습니다.',
  no_match: '질문과 관련된 자료를 찾지 못했습니다.',
  vector_meta_mismatch: '벡터 데이터가 현재 임베딩 설정과 맞지 않아 벡터 검색을 사용할 수 없습니다.',
  invalid_vectors: '선택한 제품의 벡터 데이터가 올바르지 않습니다.',
  embedding_failed: '질문 임베딩에 실패했습니다.',
  query_vector_invalid: '질문 임베딩 결과가 올바르지 않습니다.',
  ok: '검색을 완료했습니다.',
  weak: '검색 결과가 있으나 벡터 유사도로 뒷받침되지 않습니다. 근거가 충분한지는 이후 단계에서 판단해야 합니다.',
};

const emptyTimings = () => ({ total: 0, filter: 0, embed: 0, vector: 0, bm25: 0, fuse: 0 });

function emptyDiagnostics(): RetrievalDiagnostics {
  return {
    candidateCount: 0,
    excludedNotUsable: 0,
    queryErrorCodes: [],
    errorCodeMatchIds: [],
    vectorBelowThreshold: [],
    invalidVectors: [],
    metaProblems: [],
    embeddingErrorCode: null,
    timingsMs: emptyTimings(),
  };
}

export class RetrievalService {
  private readonly indexCache = new Map<string, { chunks: readonly Chunk[]; index: Bm25Index }>();

  constructor(private readonly deps: RetrievalServiceDeps) {}

  async search(productId: string, query: string, options: SearchOptions = {}): Promise<RetrievalResult> {
    const t0 = performance.now();
    const cfg = this.deps.retrieval;
    const mode: SearchMode = options.mode ?? cfg.mode;
    const vectorTopK = options.vectorTopK ?? cfg.vectorTopK;
    const bm25TopK = options.bm25TopK ?? cfg.bm25TopK;
    const finalTopK = options.finalTopK ?? cfg.finalTopK;
    const threshold = options.similarityThreshold ?? cfg.similarityThreshold;
    const weakThreshold = options.weakEvidenceThreshold ?? cfg.weakEvidenceThreshold;
    const rrfK = options.rrfK ?? cfg.fusion.k;
    const useFilter = options.modelFilter ?? cfg.modelFilter;

    const diag = emptyDiagnostics();
    const warnings: RetrievalWarning[] = [];
    const finish = (status: RetrievalStatus, reason: RetrievalReason | null, message: string, results: RetrievedChunk[] = []): RetrievalResult => {
      const total = performance.now() - t0;
      diag.timingsMs.total = total;
      return { status, reason, message, mode, productId, results, warnings, diagnostics: diag, elapsedMs: total };
    };

    // 1) 제품 필터
    const tf = performance.now();
    const outcome = filterCandidates({ productId, products: this.deps.dataset.products, chunks: this.deps.dataset.chunks, eligibility: this.deps.eligibility });
    diag.timingsMs.filter = performance.now() - tf;
    if (outcome.kind === 'unsupported') return finish('unsupported_product', outcome.reason, MESSAGES[outcome.reason] as string);
    diag.excludedNotUsable = outcome.excluded.notUsable;
    if (outcome.kind === 'no_candidates') return finish('no_results', 'no_candidates', MESSAGES.no_candidates as string);

    let candidates = outcome.candidates;
    if (!useFilter) {
      // 비교 실험 전용: 제품 연결 필터 해제. 지원 상태 검사는 위에서 이미 끝났다.
      candidates = this.deps.dataset.chunks.filter((c) => isUsableChunk(c, this.deps.eligibility));
      warnings.push({ code: 'FILTER_DISABLED', message: '제품 필터가 꺼져 있습니다(비교 실험 전용).' });
    }
    diag.candidateCount = candidates.length;

    if (typeof query !== 'string' || query.trim().length === 0) return finish('no_results', 'empty_query', MESSAGES.empty_query as string);
    diag.queryErrorCodes = extractErrorCodes(query);

    const wantVector = mode === 'vector' || mode === 'hybrid';
    const wantBm25 = mode === 'bm25' || mode === 'hybrid';

    // 2) 벡터 검색 (독립 실행; 실패해도 BM25는 계속한다)
    const vr = wantVector ? await this.runVector(query, candidates, { vectorTopK, threshold }, diag) : null;
    const vec: VectorSearchResult | null = vr?.result ?? null;
    const vectorFailure = vr?.failure ?? null;
    if (diag.invalidVectors.length > 0 && !vectorFailure) {
      warnings.push({ code: 'INVALID_VECTORS_SKIPPED', message: `올바르지 않은 벡터 ${diag.invalidVectors.length}개를 검색에서 제외했습니다.` });
    }

    // 3) BM25 검색
    let bm: Bm25Hit[] = [];
    if (wantBm25) {
      const tb = performance.now();
      const index = this.bm25Index(useFilter ? productId : '*', candidates);
      bm = searchBm25(index, query, { topK: bm25TopK, minScore: cfg.bm25.minScore });
      diag.timingsMs.bm25 = performance.now() - tb;
      diag.errorCodeMatchIds = bm.filter((h) => h.errorCodeMatch).map((h) => h.chunkId);
    }

    // 4) 융합 (단독 모드는 단일 목록을 그대로 순위화)
    const tfu = performance.now();
    const vecHits: VectorHit[] = vec ? vec.hits : [];
    const fused = rrfFuse([vecHits, bm], rrfK, finalTopK);
    diag.timingsMs.fuse = performance.now() - tfu;

    const byId = new Map(candidates.map((c) => [c.id, c]));
    const vecById = new Map(vecHits.map((h) => [h.chunkId, h]));
    const bmById = new Map(bm.map((h) => [h.chunkId, h]));
    const results: RetrievedChunk[] = fused.flatMap((f, i) => {
      const c = byId.get(f.chunkId);
      if (!c) return [];
      const v = vecById.get(f.chunkId);
      const b = bmById.get(f.chunkId);
      return [
        {
          productId,
          chunkId: c.id,
          text: c.text,
          sourceUrl: c.sourceUrl,
          docTitle: c.docTitle,
          section: c.section,
          page: c.page,
          errorCodes: c.errorCodes,
          rank: i + 1,
          rrfScore: f.rrfScore,
          vector: v ? { score: v.score, rank: v.rank } : null,
          bm25: b ? { score: b.score, rank: b.rank, errorCodeMatch: b.errorCodeMatch, matchedCodes: b.matchedCodes } : null,
        },
      ];
    });

    // 5) 상태 판정 — 근거가 충분한지의 최종 판단은 하지 않는다.
    if (vectorFailure) {
      warnings.push({ code: 'VECTOR_SEARCH_UNAVAILABLE', message: '벡터 검색을 사용하지 못했습니다. BM25 결과만 포함될 수 있습니다.' });
      return finish(vectorFailure.status, vectorFailure.reason, MESSAGES[vectorFailure.reason] as string, mode === 'hybrid' ? results : []);
    }
    if (results.length === 0) return finish('no_results', 'no_match', MESSAGES.no_match as string);

    // 근거 부족 경고 기준(weakThreshold)은 후보 제외 기준(threshold)과 별개다.
    // 후보 제외 기준을 낮춰 더 많은 후보를 남기더라도, 경고 기준을 넘는 벡터 근거가 없으면 weak_evidence로 표시한다.
    const hasVectorSupport = results.some((r) => r.vector !== null && r.vector.score >= weakThreshold);
    const codeOnly = !hasVectorSupport && results.some((r) => r.bm25?.errorCodeMatch);
    if (mode === 'hybrid' && !hasVectorSupport) {
      warnings.push({ code: 'NO_VECTOR_SUPPORT', message: '벡터 유사도 기준을 넘은 결과가 없어 BM25 결과만 포함되었습니다.' });
    }
    if (codeOnly && mode !== 'vector') {
      warnings.push({ code: 'ERROR_CODE_MATCH_ONLY', message: '오류 코드 일치만으로는 실제 원인이나 답변 가능 여부를 확정할 수 없습니다.' });
    }
    const hasLowVector = results.some((r) => r.vector !== null && r.vector.score < weakThreshold);
    if (wantVector && (diag.vectorBelowThreshold.length > 0 || hasLowVector) && !hasVectorSupport) {
      warnings.push({ code: 'LOW_VECTOR_SIMILARITY', message: `벡터 유사도가 기준(${weakThreshold}) 미만입니다. 기준은 초기 경고값이며 답변 가능 여부를 확정하지 않습니다.` });
    }
    const weak = mode === 'hybrid' && !hasVectorSupport;
    return finish(weak ? 'weak_evidence' : 'ok', null, MESSAGES[weak ? 'weak' : 'ok'] as string, results);
  }

  private bm25Index(key: string, candidates: readonly Chunk[]): Bm25Index {
    const hit = this.indexCache.get(key);
    if (hit && hit.chunks.length === candidates.length && hit.chunks.every((c, i) => c === candidates[i])) return hit.index;
    const index = buildBm25Index(candidates, this.deps.retrieval.bm25);
    this.indexCache.set(key, { chunks: candidates, index });
    return index;
  }

  private async runVector(
    query: string,
    candidates: readonly Chunk[],
    o: { vectorTopK: number; threshold: number },
    diag: RetrievalDiagnostics,
  ): Promise<{ result: VectorSearchResult | null; failure: { status: RetrievalStatus; reason: RetrievalReason } | null }> {
    const { vectors } = this.deps.dataset;
    const meta = vectors.meta;
    if (!meta) {
      diag.metaProblems = ['vectors.meta가 없습니다.'];
      return { result: null, failure: { status: 'data_error', reason: 'vector_meta_mismatch' } };
    }
    const problems = checkMetaCompatibility(meta, this.deps.embedding);
    if (problems.length > 0) {
      diag.metaProblems = problems;
      return { result: null, failure: { status: 'data_error', reason: 'vector_meta_mismatch' } };
    }

    const te = performance.now();
    let q: number[];
    try {
      q = await this.deps.embedder.embedQuery(query);
    } catch (e) {
      diag.embeddingErrorCode = typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : 'UNKNOWN';
      diag.timingsMs.embed = performance.now() - te;
      return { result: null, failure: { status: 'embedding_error', reason: 'embedding_failed' } };
    }
    diag.timingsMs.embed = performance.now() - te;

    const tv = performance.now();
    try {
      const result = vectorSearch({
        queryVector: q,
        candidateIds: candidates.map((c) => c.id),
        vectors: vectors.vectors,
        topK: o.vectorTopK,
        threshold: o.threshold,
        check: { dimension: this.deps.embedding.dimension, normTolerance: this.deps.embedding.verify.normTolerance },
      });
      diag.timingsMs.vector = performance.now() - tv;
      diag.invalidVectors = result.invalid;
      diag.vectorBelowThreshold = result.belowThreshold;
      if (result.scored === 0) return { result: null, failure: { status: 'data_error', reason: 'invalid_vectors' } };
      return { result, failure: null };
    } catch (e) {
      diag.timingsMs.vector = performance.now() - tv;
      if (e instanceof VectorSearchError) return { result: null, failure: { status: 'embedding_error', reason: 'query_vector_invalid' } };
      throw e;
    }
  }
}
