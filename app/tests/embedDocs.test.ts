/** scripts/lib/embedDocs 테스트 — 임시 폴더 + mock 임베딩. 운영 데이터(public/data)는 건드리지 않는다. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { embedDocs, PRODUCTION_DATA_DIR } from '../scripts/lib/embedDocs';
import { validateDataset } from '../src/data/validators/dataset';
import { EmbeddingEngine, loadEmbeddingConfig, type ModelRunner, type TokenizerLike } from '../src/embedding';
import type { Chunk } from '../src/types';
import { buildFixture, FIXTURE_OPTIONS } from './fixtures/fake-dataset';

const config = loadEmbeddingConfig();
const tokenizer: TokenizerLike = {
  encode: (t) => {
    const ids = [2, ...Array.from(t, (c) => c.charCodeAt(0) % 500), 1];
    return { ids, attention_mask: ids.map(() => 1) };
  },
};
const okRunner: ModelRunner = {
  run: async ({ ids }) => ({ sentenceEmbedding: Array.from({ length: config.dimension }, (_, i) => ((ids.length + i) % 5) + 1) }),
};
const engine = (runner: ModelRunner = okRunner) => new EmbeddingEngine({ config, tokenizer, runner });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'embed-docs-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function writeInputs(mutate?: (c: Chunk[]) => unknown) {
  const fx = await buildFixture();
  const chunks = mutate ? mutate(fx.chunks) : fx.chunks;
  const productsPath = join(dir, 'in-products.json');
  const chunksPath = join(dir, 'in-chunks.json');
  writeFileSync(productsPath, JSON.stringify(fx.products));
  writeFileSync(chunksPath, JSON.stringify(chunks));
  return { productsPath, chunksPath, outDir: join(dir, 'out') };
}

const base = (inputs: Awaited<ReturnType<typeof writeInputs>>, extra = {}) => ({
  ...inputs,
  provider: engine(),
  config,
  ...FIXTURE_OPTIONS,
  copySources: true,
  ...extra,
});

describe('embedDocs', () => {
  it('성공하면 vectors.json·manifest.json을 쓰고 전체 검증을 통과한다', async () => {
    const inputs = await writeInputs();
    const progress: number[] = [];
    const r = await embedDocs(base(inputs, { onProgress: (p: { done: number }) => progress.push(p.done) }));
    expect(r.ok).toBe(true);
    expect(progress).toEqual([1, 2]);
    expect(r.counts).toEqual({ products: 3, chunks: 2, vectors: 2 });

    const read = (f: string): unknown => JSON.parse(readFileSync(join(inputs.outDir, f), 'utf-8'));
    const vectors = read('vectors.json') as { meta: { chunksHash: string; processing: { revision: string } }; vectors: Record<string, number[]> };
    expect(vectors.meta.chunksHash).toBe(r.chunksHash);
    expect(vectors.meta.processing.revision).toBe(config.model.revision);
    expect(Object.values(vectors.vectors).every((v) => v.length === 768)).toBe(true);
    const res = await validateDataset(
      { products: read('products.json'), chunks: read('chunks.json'), vectors, manifest: read('manifest.json') },
      FIXTURE_OPTIONS,
    );
    expect(res.ok).toBe(true);
    expect(existsSync(join(inputs.outDir, 'vectors.json.tmp'))).toBe(false);
  });

  it('운영 데이터 폴더에는 --allow-production 없이 쓰지 않는다', async () => {
    const inputs = await writeInputs();
    const r = await embedDocs(base(inputs, { outDir: PRODUCTION_DATA_DIR }));
    expect(r.ok).toBe(false);
    expect(r.issues[0]?.code).toBe('OUTPUT_FORBIDDEN');
    expect(r.written).toEqual([]);
  });

  it('기존 출력은 --overwrite 없이 덮어쓰지 않는다', async () => {
    const inputs = await writeInputs();
    expect((await embedDocs(base(inputs))).ok).toBe(true);
    const before = readFileSync(join(inputs.outDir, 'vectors.json'), 'utf-8');
    const again = await embedDocs(base(inputs));
    expect(again.ok).toBe(false);
    expect(again.issues[0]?.code).toBe('OUTPUT_FORBIDDEN');
    expect(readFileSync(join(inputs.outDir, 'vectors.json'), 'utf-8')).toBe(before);
    expect((await embedDocs(base(inputs, { overwrite: true }))).ok).toBe(true);
  });

  it('사전 검증 실패(중복 ID)면 임베딩하지 않고 아무것도 쓰지 않는다', async () => {
    const inputs = await writeInputs((c) => [c[0], c[0]]);
    let calls = 0;
    const counting: ModelRunner = { run: async (i, w) => ((calls += 1), okRunner.run(i, w)) };
    const r = await embedDocs(base(inputs, { provider: engine(counting) }));
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'DUPLICATE_ID')).toBe(true);
    expect(calls).toBe(0);
    expect(existsSync(inputs.outDir)).toBe(false);
  });

  it('빈 본문·존재하지 않는 제품 참조는 사전 검증에서 거부', async () => {
    const empty = await writeInputs((c) => c.map((x, i) => (i === 0 ? { ...x, text: '   ' } : x)));
    expect((await embedDocs(base(empty))).ok).toBe(false);

    const dir2 = mkdtempSync(join(tmpdir(), 'embed-docs-'));
    try {
      const fx = await buildFixture();
      const chunksPath = join(dir2, 'c.json');
      const productsPath = join(dir2, 'p.json');
      writeFileSync(productsPath, JSON.stringify(fx.products));
      writeFileSync(chunksPath, JSON.stringify(fx.chunks.map((x, i) => (i === 0 ? { ...x, productIds: ['testco-nope'] } : x))));
      const r = await embedDocs(base({ productsPath, chunksPath, outDir: join(dir2, 'out') }));
      expect(r.ok).toBe(false);
      expect(r.issues.some((i) => i.code === 'UNKNOWN_PRODUCT_REF')).toBe(true);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it('허용되지 않은 제조사는 거부(기본 설정은 가상 제조사를 허용하지 않는다)', async () => {
    const inputs = await writeInputs();
    const r = await embedDocs({ ...inputs, provider: engine(), config, allowedManufacturers: ['lg'], allowedCategories: ['washer'] });
    expect(r.ok).toBe(false);
  });

  it('임베딩이 중간에 실패하면 부분 결과를 쓰지 않는다', async () => {
    const inputs = await writeInputs();
    let n = 0;
    const flaky: ModelRunner = {
      run: async (i, w) => {
        n += 1;
        if (n === 2) throw new Error('실패');
        return okRunner.run(i, w);
      },
    };
    const r = await embedDocs(base(inputs, { provider: engine(flaky) }));
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'EMBEDDING_FAILED')).toBe(true);
    expect(existsSync(join(inputs.outDir, 'vectors.json'))).toBe(false);
    expect(existsSync(join(inputs.outDir, 'manifest.json'))).toBe(false);
  });

  it('깨진 입력 JSON은 READ_FAILED', async () => {
    const inputs = await writeInputs();
    writeFileSync(inputs.chunksPath, '{ not json');
    const r = await embedDocs(base(inputs));
    expect(r.issues[0]?.code).toBe('READ_FAILED');
  });

  it('청크가 0개이면 meta null의 빈 벡터스토어와 일치하는 manifest를 만든다', async () => {
    const inputs = await writeInputs(() => []);
    const r = await embedDocs(base(inputs));
    expect(r.ok).toBe(true);
    expect(r.counts?.chunks).toBe(0);
    expect(JSON.parse(readFileSync(join(inputs.outDir, 'vectors.json'), 'utf-8'))).toEqual({ meta: null, vectors: {} });
  });
});
