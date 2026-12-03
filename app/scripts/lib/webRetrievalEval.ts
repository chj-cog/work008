/**
 * 웹 자료 개발용 데이터의 오프라인 검색 점검(LLM 호출 없음).
 * 평가 질문 초안(사람이 확정한 정답이 아님)에 대해 실제 검색 파이프라인을 돌려, 기대 근거 후보가 검색되는지와
 * 격리 규칙(다른 모델 자료 혼입, 제품군 일반 자료의 모델 근거 취급, 제외 항목 유입)을 관찰한다.
 * "정답 일치율"을 만들지 않는다: 기대 근거는 사전 정의 초안이며, 검색 결과는 관찰 값이다.
 */
import type { RetrievalConfig } from '../../src/config';
import type { EmbeddingConfig } from '../../src/embedding/config';
import { RetrievalService, type Eligibility, type QueryEmbedder } from '../../src/retrieval';
import type { Chunk, Product, VectorStore } from '../../src/types';
import type { ConvertedSeed } from './webResearchConvert';

export interface SeedRow {
  seedId: string;
  productId: string;
  questionType: string;
  eligibility: Eligibility;
  status: string;
  reason: string | null;
  /** 상위 결과 (rank 순) */
  top: { chunkId: string; rank: number; vectorScore: number | null; unconfirmed: boolean; safety: boolean }[];
  expected: { id: string; group: 'model' | 'general' | 'excluded' }[];
  /** 기대 근거 중 검색된 ID */
  expectedRetrieved: string[];
  /** 기대 근거 중 이 검색 자격에서는 설계상 검색 대상이 아닌 ID(제품군 일반·제외 항목) */
  expectedNotEligibleByDesign: string[];
  /** 결과 중 선택 제품이 아닌 제품에 연결된 청크(0이어야 한다) */
  foreignChunkIds: string[];
  /** 결과 중 적용 미확인(제품군 일반) 청크 */
  generalChunkIds: string[];
  /** 결과 중 안전 등급 청크 */
  safetyChunkIds: string[];
}

export interface EvalSummary {
  eligibility: Eligibility;
  seeds: number;
  /** 기대 근거(모델 근거)가 있는 질문 수 / 그중 하나 이상 검색된 수 */
  withModelExpectation: number;
  modelExpectationRetrieved: number;
  withGeneralExpectation: number;
  generalExpectationRetrieved: number;
  foreignLeakRows: number;
  rowsWithGeneralChunks: number;
  noResultRows: number;
  byStatus: Record<string, number>;
}

export async function runSeedRetrieval(args: {
  products: readonly Product[];
  chunks: readonly Chunk[];
  vectors: VectorStore;
  seeds: readonly ConvertedSeed[];
  embedder: QueryEmbedder;
  retrieval: RetrievalConfig;
  embedding: EmbeddingConfig;
  eligibility: Eligibility;
}): Promise<{ rows: SeedRow[]; summary: EvalSummary }> {
  const service = new RetrievalService({ dataset: { products: args.products, chunks: args.chunks, vectors: args.vectors }, embedder: args.embedder, retrieval: args.retrieval, embedding: args.embedding, eligibility: args.eligibility });
  const chunkById = new Map(args.chunks.map((c) => [c.id, c]));
  const rows: SeedRow[] = [];
  for (const seed of args.seeds) {
    if (!seed.productId) continue;
    const r = await service.search(seed.productId, seed.question);
    const top = r.results.map((x) => {
      const c = chunkById.get(x.chunkId);
      return { chunkId: x.chunkId, rank: x.rank, vectorScore: x.vector?.score ?? null, unconfirmed: c?.applicability === 'unconfirmed', safety: c?.criticality === 'safety' };
    });
    const got = new Set(top.map((t) => t.chunkId));
    const eligible = (e: { id: string; group: string }) => e.group === 'model' || (e.group === 'general' && args.eligibility === 'dev_unverified_with_general');
    rows.push({
      seedId: seed.id,
      productId: seed.productId,
      questionType: seed.questionType,
      eligibility: args.eligibility,
      status: r.status,
      reason: r.reason,
      top,
      expected: seed.expectedChunkIds,
      expectedRetrieved: seed.expectedChunkIds.filter((e) => got.has(e.id)).map((e) => e.id),
      expectedNotEligibleByDesign: seed.expectedChunkIds.filter((e) => !eligible(e)).map((e) => e.id),
      foreignChunkIds: r.results.filter((x) => !(chunkById.get(x.chunkId)?.productIds ?? []).includes(seed.productId as string)).map((x) => x.chunkId),
      generalChunkIds: top.filter((t) => t.unconfirmed).map((t) => t.chunkId),
      safetyChunkIds: top.filter((t) => t.safety).map((t) => t.chunkId),
    });
  }
  return { rows, summary: summarizeRows(rows, args.eligibility) };
}

export function summarizeRows(rows: readonly SeedRow[], eligibility: Eligibility): EvalSummary {
  const byStatus: Record<string, number> = {};
  let withModel = 0;
  let modelHit = 0;
  let withGeneral = 0;
  let generalHit = 0;
  for (const r of rows) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    const model = r.expected.filter((e) => e.group === 'model');
    const general = r.expected.filter((e) => e.group === 'general');
    if (model.length > 0) {
      withModel += 1;
      if (model.some((e) => r.expectedRetrieved.includes(e.id))) modelHit += 1;
    }
    if (general.length > 0 && eligibility === 'dev_unverified_with_general') {
      withGeneral += 1;
      if (general.some((e) => r.expectedRetrieved.includes(e.id))) generalHit += 1;
    }
  }
  return {
    eligibility,
    seeds: rows.length,
    withModelExpectation: withModel,
    modelExpectationRetrieved: modelHit,
    withGeneralExpectation: withGeneral,
    generalExpectationRetrieved: generalHit,
    foreignLeakRows: rows.filter((r) => r.foreignChunkIds.length > 0).length,
    rowsWithGeneralChunks: rows.filter((r) => r.generalChunkIds.length > 0).length,
    noResultRows: rows.filter((r) => r.top.length === 0).length,
    byStatus,
  };
}
