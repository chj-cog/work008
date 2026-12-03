/**
 * 웹 자료 개발용 데이터 오프라인 검색 점검 (실제 임베딩 모델, LLM 호출 없음).
 *
 *   npm run eval:web-retrieval [-- --dir drafts/web-research]
 *
 * 평가 질문 초안 24개를 두 가지 검색 자격으로 실행한다(한 번에 하나의 변수 = 제품군 일반 자료 포함 여부).
 *   dev_unverified               모델 근거(정확한 모델·지원 페이지)만
 *   dev_unverified_with_general  제품군 일반 자료(적용 미확인) 포함 — 실험군
 * 결과는 <dir>/results/retrieval-<시각>.json에 새 파일로만 저장한다(덮어쓰기 없음, 비공개 초안 폴더·gitignore).
 * 기대 근거는 사전 정의 초안이며 사람이 확정한 정답이 아니다. 결과는 관찰 값이다.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config';
import { loadEmbeddingConfig } from '../src/embedding';
import type { Eligibility } from '../src/retrieval';
import { loadDatasetDir } from './lib/retrievalData';
import { loadNodeEmbedder } from './lib/nodeModel';
import { runSeedRetrieval } from './lib/webRetrievalEval';
import type { ConvertedSeed } from './lib/webResearchConvert';

const { values } = parseArgs({ options: { dir: { type: 'string' } } });

async function main(): Promise<number> {
  const dir = resolve(values.dir ?? join('drafts', 'web-research'));
  const out = join(dir, 'out');
  if (!existsSync(join(out, 'manifest.json'))) {
    console.error(`개발용 데이터가 없습니다. 먼저 convert:web-research와 embed:docs --draft를 실행하세요: ${out}`);
    return 2;
  }
  // 초안(draft) 검증: 공개 규칙(reuse/applicability)은 건너뛰되 형태·참조·해시·벡터는 모두 검증한다.
  const dataset = await loadDatasetDir(out, { allowedManufacturers: ['lg'], allowedCategories: ['washer', 'refrigerator', 'air_conditioner'], mode: 'draft' });
  const seeds = JSON.parse(readFileSync(join(dir, 'eval-seeds.json'), 'utf-8')) as ConvertedSeed[];
  const model = await loadNodeEmbedder({ log: () => {} });
  try {
    const retrieval = loadConfig().retrieval;
    const embedding = loadEmbeddingConfig();
    const all: Record<string, unknown> = {};
    for (const eligibility of ['dev_unverified', 'dev_unverified_with_general'] as Eligibility[]) {
      const { rows, summary } = await runSeedRetrieval({ ...dataset, seeds, embedder: model.engine, retrieval, embedding, eligibility });
      all[eligibility] = { summary, rows };
      console.log(`\n[${eligibility}] 질문 ${summary.seeds}개`);
      console.log(`  모델 근거 기대 질문 ${summary.withModelExpectation}개 중 기대 후보가 검색된 질문 ${summary.modelExpectationRetrieved}개`);
      if (eligibility === 'dev_unverified_with_general') console.log(`  제품군 일반 근거 기대 질문 ${summary.withGeneralExpectation}개 중 검색 ${summary.generalExpectationRetrieved}개`);
      console.log(`  다른 제품 청크가 섞인 질문 ${summary.foreignLeakRows}개 · 제품군 일반 청크가 결과에 있는 질문 ${summary.rowsWithGeneralChunks}개 · 결과 없음 ${summary.noResultRows}개`);
      console.log(`  상태: ${JSON.stringify(summary.byStatus)}`);
      for (const r of rows) {
        const exp = r.expected.map((e) => `${e.id.replace('dev-web-', '')}[${e.group}]${r.expectedRetrieved.includes(e.id) ? '✓' : r.expectedNotEligibleByDesign.includes(e.id) ? '·' : '✗'}`).join(' ') || '(기대 근거 없음)';
        console.log(`  ${r.seedId} ${r.questionType.padEnd(12)} ${r.status.padEnd(12)} top=${r.top.slice(0, 3).map((t) => t.chunkId.replace('dev-web-', '')).join(',') || '-'}  기대: ${exp}`);
      }
    }
    mkdirSync(join(dir, 'results'), { recursive: true });
    const file = join(dir, 'results', `retrieval-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(file, `${JSON.stringify({ createdAt: new Date().toISOString(), note: '개발용·미검증 데이터의 검색 관찰 결과. 기대 근거는 사람이 확정한 정답이 아님. LLM 미호출.', embedding: { revision: embedding.model.revision }, results: all }, null, 2)}\n`, { flag: 'wx' });
    console.log(`\n저장: ${file}`);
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
