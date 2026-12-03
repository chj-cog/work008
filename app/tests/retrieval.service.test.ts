/** RetrievalService 시나리오 테스트 (가상 fixture, 결정적 가짜 임베딩 — 실제 모델 아님). */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { EmbeddingError } from '../src/embedding';
import { RetrievalService, type QueryEmbedder, type RetrievalResult } from '../src/retrieval';
import type { VectorStore } from '../src/types';
import { buildFakeStore, embeddingConfig, fakeEmbedder, fakeVector } from './fixtures/fake-embedder';
import { RETRIEVAL_CHUNKS, RETRIEVAL_PRODUCTS, RP } from './fixtures/retrieval-dataset';

const retrieval = loadConfig().retrieval;
let store: VectorStore;
beforeAll(async () => {
  store = await buildFakeStore(RETRIEVAL_CHUNKS);
});

const make = (embedder: QueryEmbedder, vectors?: VectorStore, chunks = RETRIEVAL_CHUNKS, products = RETRIEVAL_PRODUCTS) =>
  new RetrievalService({ dataset: { products, chunks, vectors: vectors ?? store }, embedder, retrieval, embedding: embeddingConfig });

/** 질문 → 지정한 청크 본문의 벡터를 돌려주는 임베더(의미를 잘 이해하는 모델을 흉내 낸 로직 검증용). */
const semantic = (chunkId: string): QueryEmbedder => ({
  embedQuery: async () => store.vectors[chunkId] as number[],
});
const ids = (r: RetrievalResult) => r.results.map((x) => x.chunkId);
const stripTime = (r: RetrievalResult) => JSON.parse(JSON.stringify({ ...r, elapsedMs: 0, diagnostics: { ...r.diagnostics, timingsMs: 0 } }));

describe('검색 시나리오', () => {
  it('1. 의미는 비슷하지만 표현이 다른 질문 → 벡터 근거가 있고 정상 검색', async () => {
    const r = await make(semantic('r100-filter')).search(RP.tc100, '필터는 얼마나 자주 씻어야 해요?');
    expect(r.status).toBe('ok');
    expect(r.results[0]).toMatchObject({ chunkId: 'r100-filter', rank: 1, productId: RP.tc100 });
    expect(r.results[0]?.vector?.score).toBeGreaterThan(0.99);
  });

  it('2. 정확한 오류 코드 질문 → BM25 코드 일치가 결과에 보존된다', async () => {
    const r = await make(fakeEmbedder()).search(RP.tc100, 'ZZ-9Q4 표시됐어요', { mode: 'bm25' });
    expect(r.results[0]).toMatchObject({ chunkId: 'r100-zz9q4' });
    expect(r.results[0]?.bm25).toMatchObject({ errorCodeMatch: true, matchedCodes: ['ZZ9Q4'] });
    expect(r.diagnostics.errorCodeMatchIds).toEqual(['r100-zz9q4']);
    expect(r.diagnostics.queryErrorCodes).toContain('ZZ9Q4');
  });

  it('2b. 오류 코드 일치만 있고 벡터 근거가 없으면 근거 부족 가능성으로 표시하되 결과는 보존', async () => {
    const unrelatedVec: QueryEmbedder = { embedQuery: async () => fakeVector('완전히 다른 문장 qqqq') };
    const r = await make(unrelatedVec).search(RP.tc100, 'ZZ-9Q4');
    expect(r.status).toBe('weak_evidence');
    expect(ids(r)).toContain('r100-zz9q4');
    expect(r.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['NO_VECTOR_SUPPORT', 'ERROR_CODE_MATCH_ONLY']));
  });

  it('3. 같은 오류 코드가 다른 모델에 있어도 선택한 모델의 자료만 반환한다', async () => {
    const svc = make(fakeEmbedder());
    for (const mode of ['vector', 'bm25', 'hybrid'] as const) {
      const a = await svc.search(RP.tc100, 'ZZ-9Q4 표시됐어요', { mode, similarityThreshold: 0 });
      expect(ids(a).some((id) => id.startsWith('r200') || id.startsWith('r300'))).toBe(false);
      expect(ids(a)).toContain('r100-zz9q4');
      const b = await svc.search(RP.tc200, 'ZZ-9Q4 표시됐어요', { mode, similarityThreshold: 0 });
      expect(ids(b).every((id) => id.startsWith('r200'))).toBe(true);
      expect(ids(b)).toContain('r200-zz9q4');
    }
  });

  it('4. 검색 대상과 무관한 질문 → 벡터 근거가 없고 정상(ok)으로 판정되지 않는다', async () => {
    const r = await make(fakeEmbedder()).search(RP.tc100, '오늘 점심으로 뭐 먹을까');
    expect(r.status).not.toBe('ok');
    expect(r.results.every((x) => x.vector === null)).toBe(true);
    const onlyVector = await make(fakeEmbedder()).search(RP.tc100, '오늘 점심으로 뭐 먹을까', { mode: 'vector' });
    expect(onlyVector).toMatchObject({ status: 'no_results', reason: 'no_match', results: [] });
    expect(onlyVector.diagnostics.vectorBelowThreshold.length).toBeGreaterThan(0);
  });

  it('5. 지원 예정/준비 중/미등록 제품은 검색하지 않고 임베딩도 호출하지 않는다', async () => {
    const counter = { calls: 0 };
    const svc = make(fakeEmbedder(counter));
    const planned = await svc.search(RP.tc300, '필터');
    const onHold = await svc.search(RP.tc400, '필터');
    const unknown = await svc.search(RP.unknown, '필터');
    expect([planned.status, planned.reason]).toEqual(['unsupported_product', 'planned']);
    expect([onHold.status, onHold.reason]).toEqual(['unsupported_product', 'on_hold']);
    expect([unknown.status, unknown.reason]).toEqual(['unsupported_product', 'unknown_product']);
    for (const r of [planned, onHold, unknown]) {
      expect(r.results).toEqual([]);
      expect(r.message.length).toBeGreaterThan(0);
    }
    expect(counter.calls).toBe(0);
  });

  it('6. 벡터와 BM25 결과가 겹치면 하나로 합치고 두 근거와 RRF 점수를 모두 보존', async () => {
    const r = await make(semantic('r100-filter')).search(RP.tc100, '필터 청소');
    const filterHit = r.results.find((x) => x.chunkId === 'r100-filter');
    expect(filterHit?.vector).not.toBeNull();
    expect(filterHit?.bm25).not.toBeNull();
    expect(new Set(ids(r)).size).toBe(ids(r).length);
    const k = retrieval.fusion.k;
    expect(filterHit?.rrfScore).toBeCloseTo(1 / (k + (filterHit?.vector?.rank as number)) + 1 / (k + (filterHit?.bm25?.rank as number)));
    expect(r.results[0]?.chunkId).toBe('r100-filter');
    expect(r.results.map((x) => x.rank)).toEqual(r.results.map((_, i) => i + 1));
  });

  it('7. 후보가 top-k보다 적으면 적은 대로 반환하고 무관한 청크로 채우지 않는다', async () => {
    const r = await make(fakeEmbedder()).search(RP.tc200, '필터 청소', { similarityThreshold: 0, finalTopK: 8, vectorTopK: 8, bm25TopK: 8 });
    expect(r.diagnostics.candidateCount).toBe(3);
    expect(r.results.length).toBeLessThanOrEqual(3);
    expect(ids(r).every((id) => id.startsWith('r200'))).toBe(true);
    const strict = await make(fakeEmbedder()).search(RP.tc200, '필터 청소', { mode: 'vector', similarityThreshold: 0.99 });
    expect(strict.results).toEqual([]);
  });

  it('8. 벡터 메타데이터가 다르면 데이터 오류 — 벡터 검색을 쓰지 않고 임베딩도 호출하지 않는다', async () => {
    const bad: VectorStore = { meta: { ...(store.meta as NonNullable<VectorStore['meta']>), processing: { ...(store.meta?.processing ?? {}), revision: 'other', output: 'mean_pooling' } }, vectors: store.vectors };
    const counter = { calls: 0 };
    const svc = make(fakeEmbedder(counter), bad);
    const v = await svc.search(RP.tc100, '필터', { mode: 'vector' });
    expect([v.status, v.reason, v.results]).toEqual(['data_error', 'vector_meta_mismatch', []]);
    expect(v.diagnostics.metaProblems.some((p) => p.includes('processing.revision'))).toBe(true);
    const h = await svc.search(RP.tc100, '필터 청소', { mode: 'hybrid' });
    expect(h.status).toBe('data_error');
    expect(h.warnings.map((w) => w.code)).toContain('VECTOR_SEARCH_UNAVAILABLE');
    expect(h.results.every((x) => x.vector === null && x.bm25 !== null)).toBe(true);
    expect(counter.calls).toBe(0);
    const dim = await svc.search(RP.tc100, '필터', { mode: 'vector' });
    expect(dim.diagnostics.metaProblems.length).toBeGreaterThan(0);
  });

  it('8b. 다른 차원·meta가 null인 벡터스토어도 데이터 오류', async () => {
    const wrongDim: VectorStore = { meta: { ...(store.meta as NonNullable<VectorStore['meta']>), dimension: 3 }, vectors: store.vectors };
    expect((await make(semantic('r100-filter')).search(RP.tc100, '필터', { mode: 'vector' })).status).toBe('ok');
    expect((await make(fakeEmbedder(), wrongDim).search(RP.tc100, '필터', { mode: 'vector' })).status).toBe('data_error');
    expect((await make(fakeEmbedder(), { meta: null, vectors: {} }).search(RP.tc100, '필터', { mode: 'vector' })).status).toBe('data_error');
  });

  it('8c. 후보 벡터가 모두 손상되면 데이터 오류, 일부만 손상되면 건너뛰고 경고', async () => {
    const meta = store.meta as NonNullable<VectorStore['meta']>;
    const allBad: VectorStore = { meta, vectors: Object.fromEntries(Object.keys(store.vectors).map((id) => [id, [1, 2, 3]])) };
    const r1 = await make(fakeEmbedder(), allBad).search(RP.tc100, '필터', { mode: 'vector' });
    expect([r1.status, r1.reason]).toEqual(['data_error', 'invalid_vectors']);
    const partial: VectorStore = { meta, vectors: { ...store.vectors, 'r100-filter': [1, 2, 3] } };
    const r2 = await make(semantic('r100-power'), partial).search(RP.tc100, '전원', { mode: 'vector' });
    expect(r2.status).toBe('ok');
    expect(r2.diagnostics.invalidVectors.map((x) => x.chunkId)).toEqual(['r100-filter']);
    expect(r2.warnings.map((w) => w.code)).toContain('INVALID_VECTORS_SKIPPED');
  });

  it('9. 빈 운영 데이터 → 제품이 없어 지원하지 않는 제품으로 처리하고 오류 없이 끝난다', async () => {
    const empty = make(fakeEmbedder(), { meta: null, vectors: {} }, [], []);
    const r = await empty.search('lg-none', '필터');
    expect(r).toMatchObject({ status: 'unsupported_product', reason: 'unknown_product', results: [] });
  });

  it('9b. 지원 제품인데 사용할 수 있는 청크가 없으면 no_results(no_candidates)이며 다른 제품 자료로 채우지 않는다', async () => {
    const onlyOthers = RETRIEVAL_CHUNKS.filter((c) => !c.productIds.includes(RP.tc100));
    const r = await make(fakeEmbedder(), store, onlyOthers).search(RP.tc100, '필터');
    expect(r).toMatchObject({ status: 'no_results', reason: 'no_candidates', results: [] });
  });

  it('10. 같은 입력·설정이면 결과가 항상 같다(시간 제외)', async () => {
    const q = '필터 청소 전원';
    const a = await make(fakeEmbedder()).search(RP.tc100, q);
    const b = await make(fakeEmbedder()).search(RP.tc100, q);
    const c = await make(fakeEmbedder()).search(RP.tc100, q);
    expect(stripTime(a)).toEqual(stripTime(b));
    expect(stripTime(b)).toEqual(stripTime(c));
  });
});

describe('검색 모드·설정·상태', () => {
  it('벡터만/BM25만/하이브리드를 각각 실행할 수 있고 해당 방식의 근거만 채운다', async () => {
    const svc = make(semantic('r100-power'));
    const v = await svc.search(RP.tc100, '전원이 안 켜져요', { mode: 'vector' });
    const b = await svc.search(RP.tc100, '전원이 안 켜져요', { mode: 'bm25' });
    const h = await svc.search(RP.tc100, '전원이 안 켜져요', { mode: 'hybrid' });
    expect(v.results.every((x) => x.vector && !x.bm25)).toBe(true);
    expect(b.results.every((x) => x.bm25 && !x.vector)).toBe(true);
    expect(h.results.some((x) => x.vector) && h.results.some((x) => x.bm25)).toBe(true);
    expect([v.mode, b.mode, h.mode]).toEqual(['vector', 'bm25', 'hybrid']);
  });

  it('BM25 단독 모드는 임베딩을 호출하지 않는다', async () => {
    const counter = { calls: 0 };
    await make(fakeEmbedder(counter)).search(RP.tc100, '필터', { mode: 'bm25' });
    expect(counter.calls).toBe(0);
  });

  it('설정(topK·임계값·RRF k)은 설정 파일 값을 쓰고 옵션으로 바꿀 수 있다', async () => {
    const svc = make(semantic('r100-filter'));
    const dflt = await svc.search(RP.tc100, '필터', { mode: 'bm25' });
    expect(dflt.results.length).toBeLessThanOrEqual(retrieval.bm25TopK);
    const one = await svc.search(RP.tc100, '필터 전원 소리', { mode: 'bm25', bm25TopK: 1 });
    expect(one.results).toHaveLength(1);
    const k10 = await svc.search(RP.tc100, '필터', { mode: 'bm25', rrfK: 10 });
    expect(k10.results[0]?.rrfScore).toBeCloseTo(1 / 11);
    const capped = await svc.search(RP.tc100, '필터 청소', { finalTopK: 1 });
    expect(capped.results).toHaveLength(1);
  });

  it('빈/공백 질문은 임베딩 없이 no_results(empty_query)', async () => {
    const counter = { calls: 0 };
    const svc = make(fakeEmbedder(counter));
    for (const q of ['', '   ']) expect(await svc.search(RP.tc100, q)).toMatchObject({ status: 'no_results', reason: 'empty_query' });
    expect(counter.calls).toBe(0);
  });

  it('임베딩 실패 → embedding_error (하이브리드는 BM25 결과 보존, 벡터 단독은 빈 결과)', async () => {
    const failing: QueryEmbedder = {
      embedQuery: async () => {
        throw new EmbeddingError('DOWNLOAD_FAILED', '다운로드 실패');
      },
    };
    const svc = make(failing);
    const v = await svc.search(RP.tc100, '필터', { mode: 'vector' });
    expect([v.status, v.reason, v.results]).toEqual(['embedding_error', 'embedding_failed', []]);
    expect(v.diagnostics.embeddingErrorCode).toBe('DOWNLOAD_FAILED');
    const h = await svc.search(RP.tc100, '필터', { mode: 'hybrid' });
    expect(h.status).toBe('embedding_error');
    expect(h.results.length).toBeGreaterThan(0);
    expect(h.results.every((x) => x.vector === null)).toBe(true);
  });

  it('질문 벡터가 잘못되면(차원·NaN) embedding_error', async () => {
    for (const vec of [[1, 2, 3], Array.from({ length: 768 }, () => Number.NaN)]) {
      const r = await make({ embedQuery: async () => vec }).search(RP.tc100, '필터', { mode: 'vector' });
      expect([r.status, r.reason]).toEqual(['embedding_error', 'query_vector_invalid']);
    }
  });

  it('결과는 A-8이 쓸 필드를 모두 보존한다', async () => {
    const r = await make(semantic('r100-zz9q4')).search(RP.tc100, 'ZZ-9Q4');
    const top = r.results[0];
    expect(top).toMatchObject({
      productId: RP.tc100,
      chunkId: 'r100-zz9q4',
      sourceUrl: expect.stringContaining('example.invalid'),
      docTitle: expect.any(String),
      section: '오류 표시',
      rank: 1,
      errorCodes: ['ZZ-9Q4'],
    });
    expect(top?.text).toContain('급수 센서');
    expect(top?.vector).toMatchObject({ rank: 1 });
    expect(top?.bm25).toMatchObject({ rank: 1, errorCodeMatch: true });
    expect(top?.rrfScore).toBeGreaterThan(0);
    expect(r.elapsedMs).toBeGreaterThan(0);
    expect(Object.keys(r.diagnostics.timingsMs)).toEqual(['total', 'filter', 'embed', 'vector', 'bm25', 'fuse']);
    expect(r.status).toBe('ok');
  });

  it('모델 필터를 끄면 경고가 붙는다(비교 실험 전용) — 기본값은 켜짐', async () => {
    expect(retrieval.modelFilter).toBe(true);
    const off = await make(fakeEmbedder()).search(RP.tc100, 'ZZ-9Q4', { mode: 'bm25', modelFilter: false, bm25TopK: 5 });
    expect(off.warnings.map((w) => w.code)).toContain('FILTER_DISABLED');
    expect(ids(off).some((id) => id.startsWith('r200'))).toBe(true);
    const on = await make(fakeEmbedder()).search(RP.tc100, 'ZZ-9Q4', { mode: 'bm25', bm25TopK: 5 });
    expect(ids(on).some((id) => id.startsWith('r200'))).toBe(false);
  });
});

describe('판단 기준 분리 (후보 제외 기준 ≠ 근거 부족 경고 기준)', () => {
  const svc = () => make(fakeEmbedder());
  const base = { vectorTopK: 8, bm25TopK: 8, finalTopK: 8 };

  it('후보 제외 기준을 낮춰도 경고 기준을 못 넘으면 결과는 보존하고 weak_evidence로 표시한다', async () => {
    const r = await svc().search(RP.tc100, '필터 청소', { ...base, similarityThreshold: 0, weakEvidenceThreshold: 0.99 });
    expect(r.status).toBe('weak_evidence');
    expect(r.results.some((x) => x.vector !== null)).toBe(true);
    expect(r.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['NO_VECTOR_SUPPORT', 'LOW_VECTOR_SIMILARITY']));
    expect(r.diagnostics.vectorBelowThreshold).toEqual([]);
  });

  it('경고 기준을 0으로 두면 같은 후보가 정상(ok)이다 — 두 기준은 독립이다', async () => {
    const r = await svc().search(RP.tc100, '필터 청소', { ...base, similarityThreshold: 0, weakEvidenceThreshold: 0 });
    expect(r.status).toBe('ok');
  });

  it('후보 제외 기준은 경고 기준과 관계없이 벡터 후보를 융합 입력에서 뺀다', async () => {
    const r = await svc().search(RP.tc100, '필터 청소', { ...base, similarityThreshold: 0.99, weakEvidenceThreshold: 0 });
    expect(r.results.every((x) => x.vector === null)).toBe(true);
    expect(r.diagnostics.vectorBelowThreshold.length).toBeGreaterThan(0);
  });
});
