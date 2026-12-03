/** 검색 구성요소 단위 테스트 (가상 fixture, 가짜 임베딩). */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { buildBm25Index, extractErrorCodes, filterCandidates, normalizeErrorCode, rrfFuse, searchBm25, tokenize, vectorSearch } from '../src/retrieval';
import { embeddingConfig, fakeVector } from './fixtures/fake-embedder';
import { RETRIEVAL_CHUNKS, RETRIEVAL_PRODUCTS, RP } from './fixtures/retrieval-dataset';
import type { Chunk } from '../src/types';

const cfg = loadConfig().retrieval;
const stop = new Set(cfg.bm25.stopwords);
const check = { dimension: embeddingConfig.dimension, normTolerance: embeddingConfig.verify.normTolerance };

describe('오류 코드 추출·정규화', () => {
  it('표기 변형을 같은 코드로 정규화한다', () => {
    expect(normalizeErrorCode('E-21')).toBe('E21');
    expect(normalizeErrorCode('e 21')).toBe('E21');
    expect(extractErrorCodes('에러 E21이 떠요')).toContain('E21');
    expect(extractErrorCodes('ZZ-9Q4 표시')).toContain('ZZ9Q4');
    expect(extractErrorCodes('E 21 표시')).toContain('E21');
    expect(extractErrorCodes('4E 코드')).toContain('4E');
    expect(extractErrorCodes('UE 표시')).toContain('UE');
  });
  it('단위·일반 약어는 코드로 보지 않는다', () => {
    expect(extractErrorCodes('용량 10kg, TV 옆, 5cm')).toEqual([]);
  });
  it('한글만 있는 문장에서는 코드가 없다', () => {
    expect(extractErrorCodes('필터는 얼마나 자주 씻어야 해요?')).toEqual([]);
  });
});

describe('tokenize', () => {
  it('한글은 2-gram, 단독 1글자 조사는 버리고 단독 단어는 유지', () => {
    expect(tokenize('필터를 씻어', stop)).toEqual(['필터', '터를', '씻어']);
    expect(tokenize('물', stop)).toEqual(['물']);
    expect(tokenize('필터가', stop)).toEqual(['필터', '터가']);
  });
  it('영문·숫자 혼합 토큰은 소문자로 보존하고 하이픈 제거본을 추가', () => {
    const t = tokenize('Error ZZ-9Q4 on TC100', stop);
    expect(t).toContain('zz-9q4');
    expect(t).toContain('zz9q4');
    expect(t).toContain('tc100');
    expect(t).toContain('#code:ZZ9Q4');
  });
  it('불용어는 제외', () => {
    expect(tokenize('어떻게 the', stop)).toEqual([]);
  });
  it('빈 문자열/공백', () => {
    expect(tokenize('   ', stop)).toEqual([]);
  });
});

describe('BM25', () => {
  const index = buildBm25Index(RETRIEVAL_CHUNKS.filter((c) => c.productIds.includes(RP.tc100)), cfg.bm25);
  const opts = { topK: 3, minScore: cfg.bm25.minScore };

  it('점수가 0 이하이거나 토큰이 겹치지 않으면 제외한다', () => {
    expect(searchBm25(index, '오늘 점심으로 뭐 먹을까', opts).every((h) => h.score > 0)).toBe(true);
    expect(searchBm25(index, 'xqzv', opts)).toEqual([]);
    expect(searchBm25(index, '   ', opts)).toEqual([]);
  });
  it('topK를 지키고 순위는 1부터 연속', () => {
    const hits = searchBm25(index, '필터 전원 소리 보관', { topK: 2, minScore: 0 });
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => h.rank)).toEqual([1, 2]);
  });
  it('오류 코드는 정확 일치하고 표기 변형도 찾는다', () => {
    const exact = searchBm25(index, 'ZZ-9Q4', opts);
    expect(exact[0]).toMatchObject({ chunkId: 'r100-zz9q4', errorCodeMatch: true, matchedCodes: ['ZZ9Q4'] });
    const variant = searchBm25(index, '에러 E21 떴어요', opts);
    expect(variant[0]).toMatchObject({ chunkId: 'r100-e21', errorCodeMatch: true });
    const lower = searchBm25(index, 'zz9q4', opts);
    expect(lower[0]?.chunkId).toBe('r100-zz9q4');
  });
  it('존재하지 않는 코드는 일치로 표시되지 않는다', () => {
    const hits = searchBm25(index, 'ZZ-0000 표시', opts);
    expect(hits.some((h) => h.errorCodeMatch)).toBe(false);
  });
  it('인덱스 메타에 토큰화 방식과 검색 필드를 기록한다', () => {
    expect(index.meta.tokenizer).toBe('hangul-bigram');
    expect(index.meta.fields).toEqual(['docTitle', 'section', 'text', 'errorCodes']);
    expect(index.meta.documents).toBe(8);
  });
  it('빈 후보로 만든 인덱스는 빈 결과', () => {
    expect(searchBm25(buildBm25Index([], cfg.bm25), '필터', opts)).toEqual([]);
  });
  it('동일 입력은 항상 같은 결과', () => {
    const a = searchBm25(index, '필터 청소', opts);
    const b = searchBm25(buildBm25Index(RETRIEVAL_CHUNKS.filter((c) => c.productIds.includes(RP.tc100)), cfg.bm25), '필터 청소', opts);
    expect(a).toEqual(b);
  });
});

describe('vectorSearch', () => {
  const ids = RETRIEVAL_CHUNKS.filter((c) => c.productIds.includes(RP.tc100)).map((c) => c.id);
  const vectors = Object.fromEntries(RETRIEVAL_CHUNKS.map((c) => [c.id, fakeVector(c.text)]));
  const base = { candidateIds: ids, vectors, topK: 5, threshold: 0.55, check };

  it('자기 자신과의 내적은 1이고 내림차순 정렬·순위 부여', () => {
    const r = vectorSearch({ ...base, queryVector: vectors['r100-filter'] as number[], threshold: 0 });
    expect(r.hits[0]).toMatchObject({ chunkId: 'r100-filter', rank: 1 });
    expect(r.hits[0]?.score).toBeCloseTo(1);
    expect(r.hits).toHaveLength(5);
    for (let i = 1; i < r.hits.length; i++) expect((r.hits[i - 1]?.score as number) >= (r.hits[i]?.score as number)).toBe(true);
  });
  it('임계값 미만은 hits에서 빠지고 belowThreshold에 남는다(무관한 청크로 채우지 않음)', () => {
    const r = vectorSearch({ ...base, queryVector: fakeVector('전혀 다른 내용 abc'), threshold: 0.99 });
    expect(r.hits).toEqual([]);
    expect(r.belowThreshold.length).toBeGreaterThan(0);
  });
  it('동점은 청크 ID 순으로 일관되게 정렬', () => {
    const v = fakeVector('동점');
    const same = { a: v, b: v, c: v };
    const r = vectorSearch({ queryVector: v, candidateIds: ['c', 'a', 'b'], vectors: same, topK: 3, threshold: 0, check });
    expect(r.hits.map((h) => h.chunkId)).toEqual(['a', 'b', 'c']);
  });
  it('누락·차원 불일치·NaN·비정규화 벡터는 건너뛰고 사유를 기록한다', () => {
    const bad = {
      ok: fakeVector('정상'),
      short: [1, 0, 0],
      nan: Array.from({ length: 768 }, () => Number.NaN),
      big: fakeVector('큰').map((x) => x * 3),
    };
    const r = vectorSearch({ queryVector: fakeVector('정상'), candidateIds: ['ok', 'short', 'nan', 'big', 'gone'], vectors: bad, topK: 5, threshold: 0, check });
    expect(r.hits.map((h) => h.chunkId)).toEqual(['ok']);
    expect(r.invalid.map((i) => `${i.chunkId}:${i.reason}`).sort()).toEqual(['big:invalid', 'gone:missing', 'nan:invalid', 'short:invalid']);
    expect(r.scored).toBe(1);
  });
  it('질문 벡터가 잘못되면 예외', () => {
    expect(() => vectorSearch({ ...base, queryVector: [1, 2, 3] })).toThrow();
    expect(() => vectorSearch({ ...base, queryVector: fakeVector('x').map((x) => x * 2) })).toThrow();
  });
  it('후보가 비어 있으면 빈 결과', () => {
    const r = vectorSearch({ ...base, candidateIds: [], queryVector: fakeVector('x') });
    expect(r).toMatchObject({ hits: [], scored: 0 });
  });
});

describe('RRF', () => {
  it('점수는 Σ 1/(k+rank), 중복은 합쳐지고 두 목록에 모두 있으면 앞선다', () => {
    const f = rrfFuse([[{ chunkId: 'a', rank: 1 }, { chunkId: 'b', rank: 2 }], [{ chunkId: 'b', rank: 1 }, { chunkId: 'c', rank: 2 }]], 60, 10);
    expect(f.map((x) => x.chunkId)).toEqual(['b', 'a', 'c']);
    expect(f[0]?.rrfScore).toBeCloseTo(1 / 62 + 1 / 61);
    expect(new Set(f.map((x) => x.chunkId)).size).toBe(f.length);
  });
  it('동점이면 더 좋은 개별 순위 → 청크 ID 순', () => {
    const f = rrfFuse([[{ chunkId: 'b', rank: 1 }], [{ chunkId: 'a', rank: 1 }]], 60, 10);
    expect(f.map((x) => x.chunkId)).toEqual(['a', 'b']);
  });
  it('limit과 빈 입력', () => {
    expect(rrfFuse([[{ chunkId: 'a', rank: 1 }, { chunkId: 'b', rank: 2 }]], 60, 1)).toHaveLength(1);
    expect(rrfFuse([[], []], 60, 5)).toEqual([]);
  });
});

describe('제품 필터', () => {
  const run = (productId: string, chunks: readonly Chunk[] = RETRIEVAL_CHUNKS) => filterCandidates({ productId, products: RETRIEVAL_PRODUCTS, chunks });

  it('선택 제품에 연결된 청크만, 같은 제조사·제품군의 다른 모델은 제외', () => {
    const r = run(RP.tc100);
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') {
      expect(r.candidates.every((c) => c.productIds.includes(RP.tc100))).toBe(true);
      expect(r.candidates.some((c) => c.id.startsWith('r200'))).toBe(false);
      expect(r.candidates).toHaveLength(8);
    }
  });
  it('planned / on_hold / 미등록은 상태별로 거부', () => {
    expect(run(RP.tc300)).toMatchObject({ kind: 'unsupported', reason: 'planned' });
    expect(run(RP.tc400)).toMatchObject({ kind: 'unsupported', reason: 'on_hold' });
    expect(run(RP.unknown)).toMatchObject({ kind: 'unsupported', reason: 'unknown_product' });
  });
  it('모델명 부분 일치로 찾지 않는다', () => {
    expect(run('testco-tc-10')).toMatchObject({ kind: 'unsupported', reason: 'unknown_product' });
  });
  it('applicability unconfirmed·reuse unclear/no 청크는 제외하고 개수를 보고', () => {
    const extra: Chunk[] = [
      { ...(RETRIEVAL_CHUNKS[0] as Chunk), id: 'x-unconfirmed', applicability: 'unconfirmed' },
      { ...(RETRIEVAL_CHUNKS[0] as Chunk), id: 'x-unclear', reuse: 'unclear' },
      { ...(RETRIEVAL_CHUNKS[0] as Chunk), id: 'x-no', reuse: 'no' },
      { ...(RETRIEVAL_CHUNKS[0] as Chunk), id: 'x-linked', applicability: 'support_page_linked' },
    ];
    const r = run(RP.tc100, [...RETRIEVAL_CHUNKS, ...extra]);
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') {
      const ids = r.candidates.map((c) => c.id);
      expect(ids).not.toContain('x-unconfirmed');
      expect(ids).not.toContain('x-unclear');
      expect(ids).not.toContain('x-no');
      expect(ids).toContain('x-linked');
      expect(r.excluded.notUsable).toBe(3);
    }
  });
  it('후보가 0개여도 다른 제품 자료로 대체하지 않는다', () => {
    const onlyOther = RETRIEVAL_CHUNKS.filter((c) => !c.productIds.includes(RP.tc100));
    expect(run(RP.tc100, onlyOther)).toMatchObject({ kind: 'no_candidates' });
    expect(run(RP.tc100, [])).toMatchObject({ kind: 'no_candidates' });
  });
});
