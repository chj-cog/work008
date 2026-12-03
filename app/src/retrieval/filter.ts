/**
 * 제품 메타데이터 필터 (docs/rag.md §2, docs/data.md).
 * 규칙: 선택한 productId가 청크 productIds에 **정확히 포함**된 청크만. 제조사·제품군이 같다는 이유로 포함하지 않는다.
 * supported 제품만 검색을 허용한다. applicability가 unconfirmed이거나 reuse가 summary_ok가 아닌 청크는 제외한다.
 * 필터 결과가 비어도 다른 제품 자료로 대체하지 않는다.
 */
import type { Chunk, Product } from '../types';

export interface ExcludedCounts {
  /** 선택 제품에 연결되었지만 applicability/reuse 조건 때문에 제외된 청크 수 */
  notUsable: number;
}

export type FilterOutcome =
  | { kind: 'ok'; product: Product; candidates: Chunk[]; excluded: ExcludedCounts }
  | { kind: 'unsupported'; reason: 'planned' | 'on_hold' | 'unknown_product'; product: Product | null }
  | { kind: 'no_candidates'; product: Product; excluded: ExcludedCounts };

export function isUsableChunk(c: Chunk): boolean {
  return c.reuse === 'summary_ok' && c.applicability !== 'unconfirmed';
}

export function filterCandidates(args: { productId: string; products: readonly Product[]; chunks: readonly Chunk[] }): FilterOutcome {
  const product = args.products.find((p) => p.id === args.productId) ?? null;
  if (!product) return { kind: 'unsupported', reason: 'unknown_product', product: null };
  if (product.supportStatus !== 'supported') {
    return { kind: 'unsupported', reason: product.supportStatus, product };
  }
  const linked = args.chunks.filter((c) => c.productIds.includes(product.id));
  const candidates = linked.filter(isUsableChunk);
  const excluded = { notUsable: linked.length - candidates.length };
  if (candidates.length === 0) return { kind: 'no_candidates', product, excluded };
  return { kind: 'ok', product, candidates, excluded };
}
