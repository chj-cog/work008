/**
 * 테스트 전용 fixture. 모든 제조사·모델명·본문은 가상이며 실제 제품·공식 자료가 아니다.
 * 이 폴더는 src/와 public/ 밖에 있어 운영 데이터와 번들에 포함되지 않는다.
 */
import { computeChunksHash } from '../../src/data/hash';
import type { Chunk, Manifest, Product, VectorStore } from '../../src/types';

export const FIXTURE_MARKER = '__TEST_FIXTURE__';
export const FIXTURE_MANUFACTURER = 'testco';

/** 가상 제조사/제품군을 허용하는 검증 옵션 (실제 설정과 분리). */
export const FIXTURE_OPTIONS = {
  allowedManufacturers: [FIXTURE_MANUFACTURER],
  allowedCategories: ['widget', 'gadget'],
};

export interface FixtureData {
  products: Product[];
  chunks: Chunk[];
  vectors: VectorStore;
  manifest: Manifest;
}

function product(modelName: string, supportStatus: Product['supportStatus']): Product {
  const slug = modelName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return {
    id: `${FIXTURE_MANUFACTURER}-${slug}`,
    manufacturer: FIXTURE_MANUFACTURER,
    category: 'widget',
    modelName,
    displayName: `[TEST] 가상 위젯 ${modelName}`,
    officialUrl: 'https://example.invalid/fixture',
    verifiedAt: '2000-01-01',
    supportStatus,
  };
}

function chunk(id: string, productId: string, text: string): Chunk {
  return {
    id,
    productIds: [productId],
    manufacturer: FIXTURE_MANUFACTURER,
    category: 'widget',
    docTitle: `${FIXTURE_MARKER} 가상 문서`,
    section: '가상 섹션',
    page: null,
    errorCodes: [],
    text: `${FIXTURE_MARKER} ${text}`,
    sourceUrl: 'https://example.invalid/fixture/doc',
    checkedAt: '2000-01-01',
    applicability: 'model_listed',
    applicabilityNote: '테스트용 가상 데이터',
    reuse: 'summary_ok',
  };
}

export async function buildFixture(): Promise<FixtureData> {
  const products = [
    product('TC-100', 'supported'),
    product('TC-200', 'planned'),
    product('TC-300', 'on_hold'),
  ];
  const chunks = [
    chunk('fx-001', 'testco-tc-100', '가상의 위젯 사용법 요약입니다.'),
    chunk('fx-002', 'testco-tc-100', '가상의 위젯 청소 방법 요약입니다.'),
  ];
  const chunksHash = await computeChunksHash(chunks);
  const vectors: VectorStore = {
    meta: {
      embeddingModel: 'fixture-embedding',
      dimension: 3,
      normalize: true,
      prefixDoc: '',
      prefixQuery: '',
      chunksHash,
      createdAt: '2000-01-01T00:00:00.000Z',
    },
    vectors: { 'fx-001': [1, 0, 0], 'fx-002': [0, 1, 0] },
  };
  const manifest: Manifest = {
    schemaVersion: 1,
    generatedAt: '2000-01-01T00:00:00.000Z',
    files: { products: 'products.json', chunks: 'chunks.json', vectors: 'vectors.json' },
    chunksHash,
    counts: { products: products.length, chunks: chunks.length, vectors: 2 },
  };
  return { products, chunks, vectors, manifest };
}

export async function buildEmptyFixture(): Promise<FixtureData> {
  const chunksHash = await computeChunksHash([]);
  return {
    products: [],
    chunks: [],
    vectors: { meta: null, vectors: {} },
    manifest: {
      schemaVersion: 1,
      generatedAt: '2000-01-01T00:00:00.000Z',
      files: { products: 'products.json', chunks: 'chunks.json', vectors: 'vectors.json' },
      chunksHash,
      counts: { products: 0, chunks: 0, vectors: 0 },
    },
  };
}
