/**
 * embed:docs --draft(초안 모드) 테스트 — 임시 폴더 + mock 임베딩. 운영 데이터는 건드리지 않는다.
 * 공개 모드는 reuse 불명확·적용 미확인 청크를 계속 거부하고, 초안 모드는 허용하되 운영 폴더에는 쓰지 못한다.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { embedDocs, PRODUCTION_DATA_DIR } from '../scripts/lib/embedDocs';
import { convertWebResearch } from '../scripts/lib/webResearchConvert';
import { validateDataset } from '../src/data/validators/dataset';
import { EmbeddingEngine, loadEmbeddingConfig, type ModelRunner, type TokenizerLike } from '../src/embedding';
import { miniDataset } from './fixtures/web-research-mini';

const config = loadEmbeddingConfig();
const tokenizer: TokenizerLike = {
  encode: (t) => {
    const ids = [2, ...Array.from(t, (c) => c.charCodeAt(0) % 500), 1];
    return { ids, attention_mask: ids.map(() => 1) };
  },
};
const runner: ModelRunner = { run: async ({ ids }) => ({ sentenceEmbedding: Array.from({ length: config.dimension }, (_, i) => ((ids.length + i) % 5) + 1) }) };
const provider = () => new EmbeddingEngine({ config, tokenizer, runner });
const catalog = { allowedManufacturers: ['lg'], allowedCategories: ['washer', 'refrigerator', 'air_conditioner'] };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'embed-web-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function inputs() {
  const r = convertWebResearch(miniDataset(), []);
  const productsPath = join(dir, 'products.json');
  const chunksPath = join(dir, 'chunks.json');
  writeFileSync(productsPath, JSON.stringify(r.products));
  writeFileSync(chunksPath, JSON.stringify(r.chunks));
  return { productsPath, chunksPath, outDir: join(dir, 'out'), n: r.chunks.length };
}

describe('embed:docs --draft', () => {
  it('공개 모드(기본)는 reuse 불명확·적용 미확인 청크를 거부하고 아무 파일도 쓰지 않는다', async () => {
    const i = inputs();
    const r = await embedDocs({ ...i, provider: provider(), config, ...catalog });
    expect(r.ok).toBe(false);
    expect(r.issues.some((x) => x.code === 'REUSE_NOT_ALLOWED')).toBe(true);
    expect(existsSync(join(i.outDir, 'vectors.json'))).toBe(false);
  });

  it('초안 모드는 벡터를 만들고, 만든 결과는 초안 검증을 통과하지만 공개 검증은 통과하지 못한다', async () => {
    const i = inputs();
    const r = await embedDocs({ ...i, provider: provider(), config, ...catalog, draft: true, copySources: true });
    expect(r.ok).toBe(true);
    expect(r.counts).toEqual({ products: 1, chunks: i.n, vectors: i.n });
    const read = (f: string): unknown => JSON.parse(readFileSync(join(i.outDir, f), 'utf-8'));
    const raw = { products: read('products.json'), chunks: read('chunks.json'), vectors: read('vectors.json'), manifest: read('manifest.json') };
    expect((await validateDataset(raw, { ...catalog, mode: 'draft' })).ok).toBe(true);
    const pub = await validateDataset(raw, catalog);
    expect(pub.ok).toBe(false);
    expect((read('vectors.json') as { meta: { processing: { revision: string } } }).meta.processing.revision).toBe(config.model.revision);
  });

  it('초안 모드는 --allow-production이 있어도 운영 데이터 폴더에 쓸 수 없다', async () => {
    const i = inputs();
    const r = await embedDocs({ ...i, outDir: PRODUCTION_DATA_DIR, provider: provider(), config, ...catalog, draft: true, allowProduction: true, overwrite: true });
    expect(r.ok).toBe(false);
    expect(r.issues[0]?.code).toBe('OUTPUT_FORBIDDEN');
    expect(r.written).toEqual([]);
  });
});
