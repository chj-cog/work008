/**
 * 검색 방식 비교 실험: npm run compare:retrieval [-- --json <out.json>] [--rebuild]
 * 가상 fixture + 실제 임베딩 모델. 결과는 fixture 기준이며 실제 제품 검색 품질이 아니다.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config';
import { loadEmbeddingConfig } from '../src/embedding';
import { RetrievalService } from '../src/retrieval';
import { RETRIEVAL_CASES } from '../tests/fixtures/retrieval-dataset';
import { runMethod, type MethodSummary } from './lib/compare';
import { loadNodeEmbedder } from './lib/nodeModel';
import { FIXTURE_DIR, loadDatasetDir, makeFixtureDataset } from './lib/retrievalData';

const { values } = parseArgs({ options: { json: { type: 'string' }, rebuild: { type: 'boolean', default: false } } });
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

async function main(): Promise<number> {
  const model = await loadNodeEmbedder({ log: console.log });
  try {
    if (values.rebuild || !existsSync(resolve(FIXTURE_DIR, 'manifest.json'))) await makeFixtureDataset(FIXTURE_DIR, model);
    const dataset = await loadDatasetDir(FIXTURE_DIR);
    const retrieval = loadConfig().retrieval;
    const service = new RetrievalService({ dataset, embedder: model.engine, retrieval, embedding: loadEmbeddingConfig() });

    const methods: MethodSummary[] = [
      await runMethod(service, RETRIEVAL_CASES, '벡터 검색', 'vector'),
      await runMethod(service, RETRIEVAL_CASES, 'BM25 검색', 'bm25'),
      await runMethod(service, RETRIEVAL_CASES, 'RRF 하이브리드', 'hybrid'),
      // 참고: 임계값 하나만 바꾼 변형(한 번에 하나의 변수)
      await runMethod(service, RETRIEVAL_CASES, '벡터 (임계값 0)', 'vector', { similarityThreshold: 0 }),
      await runMethod(service, RETRIEVAL_CASES, '하이브리드 (임계값 0)', 'hybrid', { similarityThreshold: 0 }),
    ];

    console.log(`\n[가상 fixture 기준] 질문 ${RETRIEVAL_CASES.length}개 (근거 있음 ${RETRIEVAL_CASES.filter((c) => c.expected.length).length}, 근거 없음 ${RETRIEVAL_CASES.filter((c) => !c.expected.length).length})`);
    console.log(`설정: vectorTopK ${retrieval.vectorTopK}, bm25TopK ${retrieval.bm25TopK}, finalTopK ${retrieval.finalTopK}, rrfK ${retrieval.fusion.k}, threshold ${retrieval.similarityThreshold}\n`);
    console.log('방식                    포함률  Recall@K  Recall@3  MRR    평균(ms)  근거없음 처리');
    for (const m of methods) {
      console.log(`${m.label.padEnd(22)} ${pct(m.hitRate).padStart(6)}  ${pct(m.recallAtK).padStart(7)}  ${pct(m.recallAt3).padStart(7)}  ${m.mrr.toFixed(3)}  ${m.meanMs.toFixed(2).padStart(7)}   ${pct(m.noEvidenceHandled)}`);
    }
    console.log('\n질문별 첫 기대 근거 순위 (- = 미포함, n/a = 근거 없는 질문: 상태)');
    console.log(`${'질문'.padEnd(24)} ${methods.slice(0, 3).map((m) => m.label.padEnd(14)).join(' ')}`);
    RETRIEVAL_CASES.forEach((c, i) => {
      const cells = methods.slice(0, 3).map((m) => {
        const o = m.outcomes[i];
        return (o && o.hit !== null ? (o.firstRank ? `#${o.firstRank}` : '-') : `n/a:${o?.status}`).padEnd(14);
      });
      console.log(`${c.id.padEnd(24)} ${cells.join(' ')}`);
    });
    if (values.json) {
      writeFileSync(resolve(values.json), JSON.stringify({ note: '가상 fixture 기준 결과. 실제 제품 검색 품질이 아님.', retrieval, methods }, null, 2));
      console.log(`\nJSON 저장: ${resolve(values.json)}`);
    }
    return 0;
  } finally {
    await model.dispose();
  }
}

main().then(
  (c) => process.exit(c),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
