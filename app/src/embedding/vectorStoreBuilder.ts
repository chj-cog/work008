import { computeChunksHash } from '../data/hash';
import type { Chunk, VectorStore } from '../types';
import { metaFromConfig, type EmbeddingConfig } from './config';
import { assertValidEmbedding } from './math';
import type { EmbeddingProvider } from './index';

export interface BuildProgress {
  done: number;
  total: number;
  chunkId: string;
}

export interface BuildVectorStoreResult {
  store: VectorStore;
  /** 최대 토큰 수를 넘어 잘린 청크 ID */
  truncatedChunkIds: string[];
  chunksHash: string;
}

/**
 * 청크 전체를 임베딩해 VectorStore를 만든다. 하나라도 실패하면 예외를 던지며 부분 결과는 반환하지 않는다.
 * 청크 ID 중복·빈 본문은 호출 전에 validateChunks로 걸러져야 하지만 여기서도 중복을 막는다.
 */
export async function buildVectorStore(
  chunks: readonly Chunk[],
  provider: EmbeddingProvider,
  config: EmbeddingConfig,
  opts: { createdAt?: string; onProgress?: (p: BuildProgress) => void } = {},
): Promise<BuildVectorStoreResult> {
  const seen = new Set<string>();
  for (const c of chunks) {
    if (seen.has(c.id)) throw new Error(`중복된 청크 ID: ${c.id}`);
    seen.add(c.id);
  }

  const vectors: Record<string, number[]> = {};
  const truncatedChunkIds: string[] = [];
  let done = 0;
  for (const chunk of chunks) {
    const r = await provider.embedDocument({ text: chunk.text, title: chunk.docTitle });
    assertValidEmbedding(r.vector, {
      dimension: config.dimension,
      normTolerance: config.verify.normTolerance,
      expectNormalized: config.normalize,
    });
    vectors[chunk.id] = r.vector;
    if (r.truncated) truncatedChunkIds.push(chunk.id);
    done += 1;
    opts.onProgress?.({ done, total: chunks.length, chunkId: chunk.id });
  }

  const chunksHash = await computeChunksHash(chunks);
  const createdAt = opts.createdAt ?? new Date().toISOString();
  const store: VectorStore = chunks.length === 0 ? { meta: null, vectors: {} } : { meta: metaFromConfig(config, chunksHash, createdAt), vectors };
  return { store, truncatedChunkIds, chunksHash };
}
