import type { Product, SupportStatus } from '../types';

export function productsByStatus(products: readonly Product[], status: SupportStatus): Product[] {
  return products.filter((p) => p.supportStatus === status);
}

/** 답변을 생성할 수 있는 제품은 supported뿐이다 (docs/data.md 지원 상태). */
export function canAnswer(product: Product): boolean {
  return product.supportStatus === 'supported';
}

/** UI에 노출하는 제품: supported + planned. on_hold는 노출하지 않는다. */
export function visibleProducts(products: readonly Product[]): Product[] {
  return products.filter((p) => p.supportStatus !== 'on_hold');
}

/** 제조사·제품군 선택지는 데이터에서 도출한다 (코드 하드코딩 금지). */
export function distinctManufacturers(products: readonly Product[]): string[] {
  return [...new Set(products.map((p) => p.manufacturer))].sort();
}

export function distinctCategories(products: readonly Product[], manufacturer?: string): string[] {
  const list = manufacturer ? products.filter((p) => p.manufacturer === manufacturer) : products;
  return [...new Set(list.map((p) => p.category))].sort();
}
