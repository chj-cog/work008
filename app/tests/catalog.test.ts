import { describe, expect, it } from 'vitest';
import {
  canAnswer,
  distinctCategories,
  distinctManufacturers,
  productsByStatus,
  visibleProducts,
} from '../src/products/catalog';
import { buildProductId, normalizeModelName } from '../src/products/productId';
import { buildFixture } from './fixtures/fake-dataset';

describe('productId', () => {
  it('제조사와 정규화한 모델명을 조합한다', () => {
    expect(buildProductId('testco', 'TC-100')).toBe('testco-tc-100');
    expect(buildProductId('acme', 'TC-100')).not.toBe(buildProductId('testco', 'TC-100'));
  });
  it('모델명을 소문자·하이픈으로 정규화한다', () => {
    expect(normalizeModelName('AB12.CD/34 ')).toBe('ab12-cd-34');
    expect(normalizeModelName('--X--')).toBe('x');
  });
});

describe('catalog', () => {
  it('상태별로 분류하고 supported만 답변 가능하다', async () => {
    const { products } = await buildFixture();
    expect(productsByStatus(products, 'supported')).toHaveLength(1);
    expect(productsByStatus(products, 'planned')).toHaveLength(1);
    expect(products.filter(canAnswer).map((p) => p.supportStatus)).toEqual(['supported']);
  });

  it('on_hold는 노출하지 않는다', async () => {
    const { products } = await buildFixture();
    expect(visibleProducts(products).map((p) => p.supportStatus).sort()).toEqual(['planned', 'supported']);
  });

  it('제조사·제품군 선택지를 데이터에서 도출한다', async () => {
    const { products } = await buildFixture();
    expect(distinctManufacturers(products)).toEqual(['testco']);
    expect(distinctCategories(products, 'testco')).toEqual(['widget']);
    expect(distinctManufacturers([])).toEqual([]);
  });
});
