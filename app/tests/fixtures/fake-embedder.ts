/**
 * 단위 테스트용 결정적 가짜 임베더: 글자 2-gram 해시 → 768차원 → L2 정규화. 실제 모델이 아니며 의미를 이해하지 못한다.
 * 실제 모델을 쓰는 검색 통합 테스트는 retrieval.real.test.ts.
 */
import { loadEmbeddingConfig, metaFromConfig, type EmbeddingConfig } from '../../src/embedding';
import type { Chunk, VectorStore } from '../../src/types';
import { computeChunksHash } from '../../src/data/hash';
import type { QueryEmbedder } from '../../src/retrieval';

export const embeddingConfig: EmbeddingConfig = loadEmbeddingConfig();

export function fakeVector(text: string, dim = embeddingConfig.dimension): number[] {
  const v = new Array<number>(dim).fill(0);
  const t = text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  for (let i = 0; i < t.length - 1; i++) {
    let h = 2166136261;
    for (const ch of t.slice(i, i + 2)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    v[h % dim] = (v[h % dim] as number) + 1;
  }
  const n = Math.hypot(...v);
  return n === 0 ? v.fill(1 / Math.sqrt(dim)) : v.map((x) => x / n);
}

export const fakeEmbedder = (counter?: { calls: number }): QueryEmbedder => ({
  embedQuery: async (text) => {
    if (counter) counter.calls += 1;
    return fakeVector(text);
  },
});

export async function buildFakeStore(chunks: readonly Chunk[]): Promise<VectorStore> {
  const meta = metaFromConfig(embeddingConfig, await computeChunksHash(chunks), '2000-01-01T00:00:00.000Z');
  return { meta, vectors: Object.fromEntries(chunks.map((c) => [c.id, fakeVector(c.text)])) };
}
