import { describe, expect, it } from 'vitest';
import { validateDataset, type DatasetInput } from '../src/data/validators/dataset';
import { buildEmptyFixture, buildFixture, FIXTURE_OPTIONS, type FixtureData } from './fixtures/fake-dataset';

const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

async function run(mutate: (d: FixtureData) => void, opts = FIXTURE_OPTIONS) {
  const data = structuredClone(await buildFixture());
  mutate(data);
  return validateDataset(data as unknown as DatasetInput, opts);
}

describe('validateDataset — 정상 케이스', () => {
  it('유효한 fixture는 오류 없이 통과한다', async () => {
    const r = await run(() => {});
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
  });

  it('제품·청크·벡터가 모두 비어 있는 상태는 정상이다', async () => {
    const r = await validateDataset(await buildEmptyFixture(), FIXTURE_OPTIONS);
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
  });

  it('manifest 없이도 검증할 수 있다', async () => {
    const d = await buildFixture();
    const r = await validateDataset({ products: d.products, chunks: d.chunks, vectors: d.vectors }, FIXTURE_OPTIONS);
    expect(r.ok).toBe(true);
  });
});

describe('validateDataset — 제품', () => {
  it('필수 필드 누락', async () => {
    const r = await run((d) => delete (d.products[0] as Partial<typeof d.products[0]>).displayName);
    expect(r.ok).toBe(false);
    expect(r.issues.find((i) => i.code === 'MISSING_FIELD')?.path).toBe('products[0].displayName');
  });

  it('잘못된 supportStatus', async () => {
    const r = await run((d) => ((d.products[1] as unknown as { supportStatus: string }).supportStatus = 'maybe'));
    expect(codes(r)).toContain('INVALID_SUPPORT_STATUS');
  });

  it('제품 ID 중복', async () => {
    const r = await run((d) => d.products.push(structuredClone(d.products[0]!)));
    expect(codes(r)).toContain('DUPLICATE_ID');
    expect(codes(r)).toContain('DUPLICATE_MODEL_NAME');
  });

  it('productId가 제조사+모델명 규칙과 다르면 실패', async () => {
    const r = await run((d) => (d.products[0]!.id = 'testco-wrong'));
    expect(codes(r)).toContain('PRODUCT_ID_MISMATCH');
  });

  it('허용되지 않은 제조사', async () => {
    const r = await run(() => {}, { allowedManufacturers: ['other'], allowedCategories: ['widget'] });
    expect(codes(r)).toContain('INVALID_ENUM');
  });
});

describe('validateDataset — 청크', () => {
  it('청크 ID 중복', async () => {
    const r = await run((d) => (d.chunks[1]!.id = d.chunks[0]!.id));
    expect(codes(r)).toContain('DUPLICATE_ID');
  });

  it('존재하지 않는 제품 참조', async () => {
    const r = await run((d) => (d.chunks[0]!.productIds = ['testco-nope']));
    expect(codes(r)).toContain('UNKNOWN_PRODUCT_REF');
  });

  it('적용 모델 불일치: 청크와 제품의 제품군이 다르면 실패', async () => {
    const r = await run((d) => (d.chunks[0]!.category = 'gadget'));
    expect(codes(r)).toContain('MODEL_MISMATCH');
  });

  it('공개 모드에서 적용 모델 미확인 청크는 실패, 초안 모드에서는 통과', async () => {
    const mutate = (d: FixtureData) => (d.chunks[0]!.applicability = 'unconfirmed');
    const pub = await run(mutate);
    expect(codes(pub)).toContain('UNCONFIRMED_APPLICABILITY');
    // 초안 모드: 해시가 달라지므로 벡터 요구·해시 대조는 별도 — 규칙 자체만 확인
    const d = structuredClone(await buildFixture());
    mutate(d);
    const draft = await validateDataset(d as unknown as DatasetInput, { ...FIXTURE_OPTIONS, mode: 'draft' });
    expect(codes(draft)).not.toContain('UNCONFIRMED_APPLICABILITY');
  });

  it('공개 모드에서 이용 조건이 summary_ok가 아니면 실패', async () => {
    const r = await run((d) => (d.chunks[0]!.reuse = 'unclear'));
    expect(codes(r)).toContain('REUSE_NOT_ALLOWED');
  });

  it('supported 제품에 청크가 없으면 경고(오류 아님)', async () => {
    const r = await run((d) => {
      d.chunks = [];
      d.vectors = { meta: null, vectors: {} };
      d.manifest.counts = { products: 3, chunks: 0, vectors: 0 };
    });
    expect(codes(r)).toContain('SUPPORTED_WITHOUT_CHUNKS');
    expect(r.issues.find((i) => i.code === 'SUPPORTED_WITHOUT_CHUNKS')?.severity).toBe('warning');
  });
});

describe('validateDataset — 벡터·manifest', () => {
  it('청크 없는 벡터', async () => {
    const r = await run((d) => {
      d.vectors.vectors['fx-999'] = [0, 0, 1];
      d.manifest.counts.vectors = 3;
    });
    expect(codes(r)).toContain('VECTOR_WITHOUT_CHUNK');
  });

  it('벡터 없는 청크', async () => {
    const r = await run((d) => {
      delete d.vectors.vectors['fx-002'];
      d.manifest.counts.vectors = 1;
    });
    expect(codes(r)).toContain('CHUNK_WITHOUT_VECTOR');
  });

  it('requireVectors=false면 벡터 없는 청크를 허용한다 (초안 단계)', async () => {
    const r = await run(
      (d) => {
        delete d.vectors.vectors['fx-002'];
        d.manifest.counts.vectors = 1;
      },
      { ...FIXTURE_OPTIONS, requireVectors: false } as typeof FIXTURE_OPTIONS,
    );
    expect(codes(r)).not.toContain('CHUNK_WITHOUT_VECTOR');
  });

  it('벡터 차원 불일치', async () => {
    const r = await run((d) => (d.vectors.vectors['fx-001'] = [1, 0]));
    expect(codes(r)).toContain('VECTOR_DIMENSION_MISMATCH');
  });

  it('벡터에 NaN이 있으면 실패', async () => {
    const r = await run((d) => (d.vectors.vectors['fx-001'] = [Number.NaN, 0, 0]));
    expect(codes(r)).toContain('VECTOR_INVALID_VALUE');
  });

  it('청크가 있는데 meta가 null이면 실패', async () => {
    const r = await run((d) => (d.vectors.meta = null));
    expect(codes(r)).toContain('VECTOR_META_MISSING');
  });

  it('청크 변경 후 chunksHash 불일치 (벡터 meta와 manifest 모두)', async () => {
    const r = await run((d) => (d.chunks[0]!.text += ' 변경됨'));
    const paths = r.issues.filter((i) => i.code === 'HASH_MISMATCH').map((i) => i.path);
    expect(paths).toContain('vectors.meta.chunksHash');
    expect(paths).toContain('manifest.chunksHash');
  });

  it('manifest 개수 불일치', async () => {
    const r = await run((d) => (d.manifest.counts.chunks = 5));
    expect(codes(r)).toContain('MANIFEST_COUNT_MISMATCH');
  });

  it('지원하지 않는 schemaVersion', async () => {
    const r = await run((d) => (d.manifest.schemaVersion = 99));
    expect(codes(r)).toContain('UNSUPPORTED_SCHEMA_VERSION');
  });

  it('manifest 파일 경로에 상위 경로(..)나 외부 URL은 허용하지 않는다', async () => {
    const r1 = await run((d) => (d.manifest.files.chunks = '../secret.json'));
    expect(codes(r1)).toContain('INVALID_VALUE');
    const r2 = await run((d) => (d.manifest.files.vectors = 'https://evil.example/v.json'));
    expect(codes(r2)).toContain('INVALID_VALUE');
  });

  it('배열이 아닌 입력은 INVALID_TYPE', async () => {
    const d = await buildFixture();
    const r = await validateDataset({ ...d, products: {} }, FIXTURE_OPTIONS);
    expect(codes(r)).toContain('INVALID_TYPE');
    expect(r.ok).toBe(false);
  });
});
