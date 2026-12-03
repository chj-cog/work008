/**
 * 실제 임베딩 모델을 쓰는 검색 통합 테스트 (가상 fixture). 기본 `npm test`에서는 건너뛰고 `npm run test:real`에서 실행한다.
 * 결과는 fixture 기준이며 실제 제품 검색 품질이 아니다.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadNodeEmbedder, type NodeEmbedder } from '../scripts/lib/nodeModel';
import { loadDatasetDir, makeFixtureDataset, type DatasetOnDisk } from '../scripts/lib/retrievalData';
import { loadConfig } from '../src/config';
import { loadEmbeddingConfig } from '../src/embedding';
import { RetrievalService } from '../src/retrieval';
import { RETRIEVAL_CASES, RP } from './fixtures/retrieval-dataset';

const enabled = process.env.MANUAL_AI_REAL_MODEL === '1';

describe.skipIf(!enabled)('실제 임베딩 기반 검색 (가상 fixture)', () => {
  let model: NodeEmbedder;
  let dataset: DatasetOnDisk;
  let service: RetrievalService;
  const tmp = mkdtempSync(join(tmpdir(), 'retrieval-real-'));

  beforeAll(async () => {
    model = await loadNodeEmbedder();
    await makeFixtureDataset(tmp, model);
    dataset = await loadDatasetDir(tmp);
    service = new RetrievalService({ dataset, embedder: model.engine, retrieval: loadConfig().retrieval, embedding: loadEmbeddingConfig() });
  }, 600_000);
  afterAll(async () => {
    await model?.dispose();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('표현이 다른 질문과 정확한 오류 코드 질문에서 기대 근거를 1위로 찾는다', async () => {
    for (const id of ['q-filter-paraphrase', 'q-power', 'q-code', 'q-code-variant', 'q-code-other-model']) {
      const c = RETRIEVAL_CASES.find((x) => x.id === id)!;
      const r = await service.search(c.productId, c.query);
      expect(r.results[0]?.chunkId, id).toBe(c.expected[0]);
    }
  }, 120_000);

  it('어떤 방식·질문에서도 선택하지 않은 모델의 자료가 섞이지 않는다', async () => {
    for (const c of RETRIEVAL_CASES) {
      for (const mode of ['vector', 'bm25', 'hybrid'] as const) {
        const r = await service.search(c.productId, c.query, { mode, similarityThreshold: 0 });
        for (const hit of r.results) {
          const chunk = dataset.chunks.find((x) => x.id === hit.chunkId)!;
          expect(chunk.productIds, `${c.id}/${mode}/${hit.chunkId}`).toContain(c.productId);
        }
      }
    }
  }, 300_000);

  it('무관한 질문은 하이브리드에서 정상(ok)으로 판정되지 않는다', async () => {
    const c = RETRIEVAL_CASES.find((x) => x.id === 'q-unrelated')!;
    const r = await service.search(c.productId, c.query);
    expect(r.status).not.toBe('ok');
  }, 60_000);

  it('지원 예정 제품은 검색·임베딩 없이 거부된다', async () => {
    const r = await service.search(RP.tc300, '필터');
    expect(r).toMatchObject({ status: 'unsupported_product', reason: 'planned' });
  });

  it('같은 입력은 같은 결과(시간 제외)', async () => {
    const a = await service.search(RP.tc100, '전원이 안 들어와요');
    const b = await service.search(RP.tc100, '전원이 안 들어와요');
    const strip = (r: typeof a) => JSON.stringify(r.results);
    expect(strip(a)).toBe(strip(b));
  }, 60_000);
});
