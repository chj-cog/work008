/**
 * 제품 등록·선택 규칙(순수 함수). 지원 상태 판단은 catalog.canAnswer 하나를 따른다.
 * 같은 제조사·제품군의 다른 모델을 자동으로 고르지 않는다 — 모델은 항상 사용자가 정확한 모델명으로 고른다.
 */
import type { RegisteredProduct } from '../storage';
import type { Product } from '../types';
import { canAnswer, visibleProducts } from './catalog';

export interface ModelQuery {
  manufacturer: string;
  category: string;
  text: string;
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^a-z0-9가-힣]+/g, '');

/** 등록 후보: 노출 가능한 제품(supported·planned) 중 조건에 맞고 아직 등록하지 않은 것. on_hold는 나오지 않는다. */
export function candidateModels(products: readonly Product[], q: ModelQuery, registered: readonly RegisteredProduct[]): Product[] {
  const have = new Set(registered.map((r) => r.productId));
  const needle = norm(q.text);
  return visibleProducts(products)
    .filter((p) => !have.has(p.id))
    .filter((p) => (q.manufacturer ? p.manufacturer === q.manufacturer : true))
    .filter((p) => (q.category ? p.category === q.category : true))
    .filter((p) => (needle ? norm(p.modelName).includes(needle) || norm(p.displayName).includes(needle) : true))
    .sort((a, b) => a.modelName.localeCompare(b.modelName));
}

export interface RegisteredEntry {
  productId: string;
  product: Product | null;
  /** 질문할 수 있는지(supported이고 데이터에 있음) */
  askable: boolean;
}

/** 등록 목록을 제품 데이터와 맞춘다. 데이터에서 사라졌거나 on_hold가 된 제품은 질문할 수 없는 상태로 표시한다. */
export function resolveRegistered(registered: readonly RegisteredProduct[], products: readonly Product[]): RegisteredEntry[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  return registered.map((r) => {
    const product = byId.get(r.productId) ?? null;
    return { productId: r.productId, product, askable: product !== null && canAnswer(product) };
  });
}

export const SUPPORT_LABEL: Record<Product['supportStatus'], string> = {
  supported: '지원 중',
  planned: '지원 예정',
  on_hold: '준비 중',
};
