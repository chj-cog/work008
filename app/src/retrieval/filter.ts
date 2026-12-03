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

/**
 * 검색 대상 자격. 기본 `public`은 공개 데이터 규칙(reuse summary_ok + 적용 확인) 그대로다.
 * `dev_*`는 개발 하니스에서만 명시적으로 켜는 옵션이다: 이용 조건(reuse)이 불명확한 비공개 초안을 검색해 보기 위한 것이며,
 * 데이터의 reuse·applicability 값을 바꾸지 않는다. 운영 앱(App.tsx)은 이 옵션을 전달하지 않는다.
 *   dev_unverified               reuse 무시, 적용 미확인(unconfirmed) 청크는 계속 제외
 *   dev_unverified_with_general  reuse 무시, 적용 미확인 청크도 포함(제품군 일반 자료 실험군 — 모델 근거로 취급하지 않음)
 */
export const ELIGIBILITY_MODES = ['public', 'dev_unverified', 'dev_unverified_with_general'] as const;
export type Eligibility = (typeof ELIGIBILITY_MODES)[number];

export function isUsableChunk(c: Chunk, eligibility: Eligibility = 'public'): boolean {
  if (eligibility === 'dev_unverified_with_general') return true;
  if (eligibility === 'dev_unverified') return c.applicability !== 'unconfirmed';
  return c.reuse === 'summary_ok' && c.applicability !== 'unconfirmed';
}

export function filterCandidates(args: { productId: string; products: readonly Product[]; chunks: readonly Chunk[]; eligibility?: Eligibility }): FilterOutcome {
  const product = args.products.find((p) => p.id === args.productId) ?? null;
  if (!product) return { kind: 'unsupported', reason: 'unknown_product', product: null };
  if (product.supportStatus !== 'supported') {
    return { kind: 'unsupported', reason: product.supportStatus, product };
  }
  const linked = args.chunks.filter((c) => c.productIds.includes(product.id));
  const candidates = linked.filter((c) => isUsableChunk(c, args.eligibility));
  const excluded = { notUsable: linked.length - candidates.length };
  if (candidates.length === 0) return { kind: 'no_candidates', product, excluded };
  return { kind: 'ok', product, candidates, excluded };
}
