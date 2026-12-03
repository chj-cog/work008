import type { Chunk, Manifest, Product, ValidationResult, VectorStore } from '../../types';
import { computeChunksHash } from '../hash';
import { validateChunks, type ChunkOptions } from './chunks';
import { validateManifestShape } from './manifest';
import { IssueCollector } from './primitives';
import { validateProducts } from './products';
import { validateVectorStoreShape } from './vectors';

export interface DatasetInput {
  products: unknown;
  chunks: unknown;
  vectors: unknown;
  /** 없으면 manifest 검사를 건너뛴다. */
  manifest?: unknown;
}

export interface DatasetOptions extends ChunkOptions {
  /** true(기본)면 모든 청크에 벡터가 있어야 한다. 청크 초안 단계에서는 false로 끈다. */
  requireVectors?: boolean;
}

/**
 * 청크 → 제품 참조와 적용 모델(제조사·제품군) 일치를 검사한다.
 * 벡터 없이도 쓸 수 있도록 분리되어 있다(임베딩 스크립트의 사전 검증).
 * 입력은 형태 검증을 통과한 것으로 가정한다.
 */
export function validateReferences(products: readonly Product[], chunks: readonly Chunk[], c: IssueCollector): void {
  const byId = new Map(products.map((p) => [p.id, p]));
  const referenced = new Set<string>();
  chunks.forEach((chunk, i) => {
    chunk.productIds.forEach((pid, j) => {
      const path = `chunks[${i}].productIds[${j}]`;
      const product = byId.get(pid);
      if (!product) {
        c.error('UNKNOWN_PRODUCT_REF', path, `존재하지 않는 제품을 참조합니다: ${pid}`);
        return;
      }
      referenced.add(pid);
      if (chunk.manufacturer !== product.manufacturer || chunk.category !== product.category) {
        c.error(
          'MODEL_MISMATCH',
          path,
          `청크(${chunk.manufacturer}/${chunk.category})가 제품 ${pid}(${product.manufacturer}/${product.category})와 제조사·제품군이 다릅니다.`,
        );
      }
    });
  });
  // requires: 존재해야 하고, 요구하는 청크가 적용되는 모든 제품에 요구되는 청크도 적용되어야 한다.
  const chunkById = new Map(chunks.map((ch) => [ch.id, ch]));
  chunks.forEach((chunk, i) => {
    (chunk.requires ?? []).forEach((rid, j) => {
      const path = `chunks[${i}].requires[${j}]`;
      const req = chunkById.get(rid);
      if (!req) c.error('UNKNOWN_REQUIRES_REF', path, `존재하지 않는 청크를 requires로 지정했습니다: ${rid}`);
      else if (!chunk.productIds.every((pid) => req.productIds.includes(pid))) c.error('REQUIRES_PRODUCT_MISMATCH', path, `requires 청크 ${rid}가 이 청크가 적용되는 모든 제품에 적용되지 않습니다.`);
    });
  });
  products.forEach((p, i) => {
    if (p.supportStatus === 'supported' && !referenced.has(p.id)) {
      c.warn('SUPPORTED_WITHOUT_CHUNKS', `products[${i}]`, `supported 제품에 연결된 청크가 없습니다: ${p.id}`);
    }
  });
}

/**
 * 제품·청크·벡터스토어·manifest의 형태와 상호 연결을 검증한다 (docs/data.md).
 * 제품·청크·벡터가 모두 비어 있는 상태는 정상이다.
 */
export async function validateDataset(input: DatasetInput, opts: DatasetOptions = {}): Promise<ValidationResult> {
  const c = new IssueCollector();
  const requireVectors = opts.requireVectors ?? true;

  const productsRes = validateProducts(input.products, opts);
  const chunksRes = validateChunks(input.chunks, opts);
  const vectorsRes = validateVectorStoreShape(input.vectors);
  c.merge(productsRes.issues);
  c.merge(chunksRes.issues);
  c.merge(vectorsRes.issues);

  let manifest: Manifest | undefined;
  if (input.manifest !== undefined) {
    const m = validateManifestShape(input.manifest);
    c.merge(m.issues);
    if (m.ok) manifest = input.manifest as Manifest;
  }

  // 형태가 올바른 부분만 상호 검사한다.
  const products = productsRes.ok ? (input.products as Product[]) : undefined;
  const chunks = chunksRes.ok ? (input.chunks as Chunk[]) : undefined;
  const store = vectorsRes.ok ? (input.vectors as VectorStore) : undefined;

  if (products && chunks) validateReferences(products, chunks, c);

  let chunksHash: string | undefined;
  if (chunks) chunksHash = await computeChunksHash(chunks);

  if (chunks && store) {
    const vectorIds = Object.keys(store.vectors);
    if ((chunks.length > 0 || vectorIds.length > 0) && store.meta === null) {
      c.error('VECTOR_META_MISSING', 'vectors.meta', '청크 또는 벡터가 있는데 vectors.meta가 null입니다.');
    }
    const chunkIds = new Set(chunks.map((ch) => ch.id));
    if (requireVectors) {
      chunks.forEach((ch, i) => {
        if (!(ch.id in store.vectors)) {
          c.error('CHUNK_WITHOUT_VECTOR', `chunks[${i}].id`, `벡터가 없는 청크입니다: ${ch.id}`);
        }
      });
    }
    for (const id of vectorIds) {
      if (!chunkIds.has(id)) {
        c.error('VECTOR_WITHOUT_CHUNK', `vectors.vectors[${id}]`, `대응하는 청크가 없는 벡터입니다: ${id}`);
      }
    }
    if (store.meta && chunksHash !== undefined && store.meta.chunksHash !== chunksHash) {
      c.error('HASH_MISMATCH', 'vectors.meta.chunksHash', '벡터 생성 이후 chunks.json이 변경되었습니다. 벡터를 다시 생성해야 합니다.');
    }
  }

  if (manifest) {
    const actual = {
      products: Array.isArray(input.products) ? input.products.length : undefined,
      chunks: Array.isArray(input.chunks) ? input.chunks.length : undefined,
      vectors:
        store && typeof store.vectors === 'object' ? Object.keys(store.vectors).length : undefined,
    };
    for (const key of ['products', 'chunks', 'vectors'] as const) {
      const a = actual[key];
      if (a !== undefined && manifest.counts[key] !== a) {
        c.error('MANIFEST_COUNT_MISMATCH', `manifest.counts.${key}`, `manifest(${manifest.counts[key]})와 실제 개수(${a})가 다릅니다.`);
      }
    }
    if (chunksHash !== undefined && manifest.chunksHash !== chunksHash) {
      c.error('HASH_MISMATCH', 'manifest.chunksHash', 'manifest의 chunksHash가 chunks.json과 일치하지 않습니다.');
    }
  }

  return c.result();
}
