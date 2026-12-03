import type { Chunk, Manifest, Product, VectorStore } from '../types';
import { SUPPORTED_SCHEMA_VERSION } from '../types';
import { computeChunksHash } from './hash';

/** 제품·청크·벡터스토어에서 manifest를 만든다 (개수와 chunksHash를 실제 데이터로 계산). */
export async function buildManifest(input: {
  products: readonly Product[];
  chunks: readonly Chunk[];
  vectors: VectorStore;
  files?: Manifest['files'];
  generatedAt?: string;
}): Promise<Manifest> {
  return {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    files: input.files ?? { products: 'products.json', chunks: 'chunks.json', vectors: 'vectors.json' },
    chunksHash: await computeChunksHash(input.chunks),
    counts: {
      products: input.products.length,
      chunks: input.chunks.length,
      vectors: Object.keys(input.vectors.vectors).length,
    },
  };
}
