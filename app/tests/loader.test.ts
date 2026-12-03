import { describe, expect, it } from 'vitest';
import { loadDataset, type FetchJson } from '../src/data/loader';
import { buildEmptyFixture, buildFixture, FIXTURE_OPTIONS, type FixtureData } from './fixtures/fake-dataset';

function fakeFetch(d: FixtureData, overrides: Record<string, unknown> = {}): FetchJson {
  const files: Record<string, unknown> = {
    'data/manifest.json': d.manifest,
    'data/products.json': d.products,
    'data/chunks.json': d.chunks,
    'data/vectors.json': d.vectors,
    ...overrides,
  };
  return async (url) => {
    if (!(url in files)) throw new Error(`404 ${url}`);
    return structuredClone(files[url]);
  };
}

describe('loadDataset', () => {
  it('정상 데이터는 ready', async () => {
    const r = await loadDataset({ baseUrl: 'data/', fetchJson: fakeFetch(await buildFixture()), validation: FIXTURE_OPTIONS });
    expect(r.state).toBe('ready');
    expect(r.dataset?.products).toHaveLength(3);
  });

  it('빈 데이터는 empty (정상 상태)', async () => {
    const r = await loadDataset({ baseUrl: 'data/', fetchJson: fakeFetch(await buildEmptyFixture()), validation: FIXTURE_OPTIONS });
    expect(r.state).toBe('empty');
    expect(r.issues).toEqual([]);
    expect(r.dataset?.products).toEqual([]);
  });

  it('baseUrl 끝 슬래시가 없어도 동작한다', async () => {
    const r = await loadDataset({ baseUrl: 'data', fetchJson: fakeFetch(await buildEmptyFixture()) });
    expect(r.state).toBe('empty');
  });

  it('검증 실패는 invalid이며 dataset을 노출하지 않는다', async () => {
    const d = await buildFixture();
    const bad = structuredClone(d.chunks);
    bad[0]!.productIds = ['testco-nope'];
    const r = await loadDataset({ baseUrl: 'data/', fetchJson: fakeFetch(d, { 'data/chunks.json': bad }), validation: FIXTURE_OPTIONS });
    expect(r.state).toBe('invalid');
    expect(r.dataset).toBeNull();
    expect(r.issues.some((i) => i.code === 'UNKNOWN_PRODUCT_REF')).toBe(true);
  });

  it('파일을 읽지 못하면 error', async () => {
    const d = await buildFixture();
    const fetchJson: FetchJson = async (url) => {
      if (url.endsWith('chunks.json')) throw new Error('network down');
      return fakeFetch(d)(url);
    };
    const r = await loadDataset({ baseUrl: 'data/', fetchJson, validation: FIXTURE_OPTIONS });
    expect(r.state).toBe('error');
    expect(r.error).toContain('network down');
  });

  it('manifest가 안전하지 않은 경로를 가리키면 파일을 읽지 않고 invalid', async () => {
    const d = await buildEmptyFixture();
    d.manifest.files.chunks = '../outside.json';
    let requested = 0;
    const base = fakeFetch(d);
    const fetchJson: FetchJson = async (url) => {
      requested += 1;
      return base(url);
    };
    const r = await loadDataset({ baseUrl: 'data/', fetchJson });
    expect(r.state).toBe('invalid');
    expect(requested).toBe(1); // manifest만 요청
  });
});
