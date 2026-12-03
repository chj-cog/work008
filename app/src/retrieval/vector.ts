/**
 * 벡터 검색: 정규화된 벡터의 내적(= 코사인). 사용 전에 질문·문서 벡터의 차원·유한값·L2 노름을 검증한다.
 * 잘못된 문서 벡터는 건너뛰고 `invalid`에 사유와 함께 기록한다(조용히 무시하지 않는다).
 */
import { checkEmbedding } from '../embedding/math';
import type { VectorStore } from '../types';

export interface VectorCheckOptions {
  dimension: number;
  normTolerance: number;
}

export interface VectorHit {
  chunkId: string;
  score: number;
  rank: number;
}

export interface InvalidVector {
  chunkId: string;
  reason: 'missing' | 'invalid';
  detail: string;
}

export interface VectorSearchResult {
  /** topK 안에서 임계값 이상인 후보 (순위는 전체 유효 후보 기준) */
  hits: VectorHit[];
  /** topK 안에 들었지만 similarityThreshold 미만이라 제외된 후보(진단용) */
  belowThreshold: VectorHit[];
  invalid: InvalidVector[];
  /** 검사를 통과한 문서 벡터 수 */
  scored: number;
}

export class VectorSearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VectorSearchError';
  }
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
  return s;
}

export function vectorSearch(args: {
  queryVector: readonly number[];
  candidateIds: readonly string[];
  vectors: VectorStore['vectors'];
  topK: number;
  threshold: number;
  check: VectorCheckOptions;
}): VectorSearchResult {
  const { queryVector, candidateIds, vectors, topK, threshold, check } = args;
  const opts = { ...check, expectNormalized: true };
  const q = checkEmbedding(queryVector, opts);
  if (!q.ok) throw new VectorSearchError(`질문 벡터가 올바르지 않습니다: ${q.problems.join('; ')}`);

  const invalid: InvalidVector[] = [];
  const scoredHits: { chunkId: string; score: number }[] = [];
  for (const id of candidateIds) {
    const v = Object.hasOwn(vectors, id) ? vectors[id] : undefined;
    if (!v) {
      invalid.push({ chunkId: id, reason: 'missing', detail: '벡터가 없습니다.' });
      continue;
    }
    const c = checkEmbedding(v, opts);
    if (!c.ok) {
      invalid.push({ chunkId: id, reason: 'invalid', detail: c.problems.join('; ') });
      continue;
    }
    scoredHits.push({ chunkId: id, score: dot(queryVector, v) });
  }
  scoredHits.sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId));
  const ranked: VectorHit[] = scoredHits.map((h, i) => ({ ...h, rank: i + 1 }));
  const top = ranked.slice(0, topK);
  return {
    hits: top.filter((h) => h.score >= threshold),
    belowThreshold: top.filter((h) => h.score < threshold),
    invalid,
    scored: scoredHits.length,
  };
}
