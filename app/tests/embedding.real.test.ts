/**
 * 실제 모델 통합 테스트 (mock 아님). 모델 파일(~195MB)이 .model-cache에 있어야 하며 없으면 받는다.
 * 기본 `npm test`에서는 건너뛰고 `npm run test:real`(MANUAL_AI_REAL_MODEL=1)로만 실행한다.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { embedDocs } from '../scripts/lib/embedDocs';
import { loadNodeEmbedder, type NodeEmbedder } from '../scripts/lib/nodeModel';
import { validateDataset } from '../src/data/validators/dataset';
import { checkEmbedding, cosine } from '../src/embedding';
import { buildFixture, FIXTURE_OPTIONS } from './fixtures/fake-dataset';
import { EMBEDDING_SENTENCES } from './fixtures/embedding-sentences';

const enabled = process.env.MANUAL_AI_REAL_MODEL === '1';

describe.skipIf(!enabled)('실제 EmbeddingGemma (ONNX WASM, Node)', () => {
  let model: NodeEmbedder;
  const tmp = mkdtempSync(join(tmpdir(), 'embed-real-'));
  beforeAll(async () => {
    model = await loadNodeEmbedder();
  }, 600_000);
  afterAll(async () => {
    await model?.dispose();
    rmSync(tmp, { recursive: true, force: true });
  });

  const opts = () => ({ dimension: model.config.dimension, normTolerance: model.config.verify.normTolerance, expectNormalized: true });

  it('모든 가상 문장이 768차원·L2 노름 1·유한값', async () => {
    for (const s of EMBEDDING_SENTENCES) {
      const v = s.kind === 'query' ? await model.engine.embedQuery(s.text) : (await model.engine.embedDocument({ text: s.text })).vector;
      expect(checkEmbedding(v, opts()).ok, s.id).toBe(true);
    }
  }, 120_000);

  it('의미: 유사 문장 > 무관 문장, 동일 문장은 동일 벡터', async () => {
    const q = await model.engine.embedQuery(EMBEDDING_SENTENCES.find((s) => s.id === 'sim-q')!.text);
    const sim = (await model.engine.embedDocument({ text: EMBEDDING_SENTENCES.find((s) => s.id === 'sim-d')!.text })).vector;
    const unrel = (await model.engine.embedDocument({ text: EMBEDDING_SENTENCES.find((s) => s.id === 'unrel-d')!.text })).vector;
    expect(cosine(q, sim)).toBeGreaterThan(cosine(q, unrel) + 0.2);
    const a = (await model.engine.embedDocument({ text: '같은 문장' })).vector;
    const b = (await model.engine.embedDocument({ text: '같은 문장' })).vector;
    expect(cosine(a, b)).toBeGreaterThan(0.99999);
  }, 120_000);

  it('가상 데이터셋을 임베딩해 임시 폴더에 쓰고 전체 검증을 통과한다', async () => {
    const fx = await buildFixture();
    const productsPath = join(tmp, 'p.json');
    const chunksPath = join(tmp, 'c.json');
    writeFileSync(productsPath, JSON.stringify(fx.products));
    writeFileSync(chunksPath, JSON.stringify(fx.chunks));
    const outDir = join(tmp, 'out');
    const r = await embedDocs({ productsPath, chunksPath, outDir, provider: model.engine, config: model.config, copySources: true, ...FIXTURE_OPTIONS });
    expect(r.ok).toBe(true);
    const read = (f: string): unknown => JSON.parse(readFileSync(join(outDir, f), 'utf-8'));
    const res = await validateDataset(
      { products: read('products.json'), chunks: read('chunks.json'), vectors: read('vectors.json'), manifest: read('manifest.json') },
      FIXTURE_OPTIONS,
    );
    expect(res.ok).toBe(true);
  }, 120_000);
});
