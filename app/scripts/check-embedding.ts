/**
 * 임베딩 점검: 차원·L2 노름·NaN/Inf·소요 시간, Node 결과 저장, Node↔브라우저 벡터 비교.
 *
 *   npm run check:embedding                          # Node 점검
 *   npm run check:embedding -- --out <file.json>     # Node 벡터 저장 (브라우저 하니스와 비교용)
 *   npm run check:embedding -- --browser-json <file> # 저장된 브라우저 벡터와 코사인 비교 (기준: config.verify.nodeBrowserMinCosine)
 *
 * 가상 문장은 tests/fixtures/embedding-sentences.ts (운영 데이터 아님).
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkEmbedding, cosine } from '../src/embedding';
import { EMBEDDING_SENTENCES } from '../tests/fixtures/embedding-sentences';
import { loadNodeEmbedder } from './lib/nodeModel';

const { values } = parseArgs({
  options: { out: { type: 'string' }, 'browser-json': { type: 'string' }, 'cache-dir': { type: 'string' } },
});

interface VectorFile {
  environment: string;
  model: string;
  vectors: Record<string, number[]>;
}

async function main(): Promise<number> {
  const model = await loadNodeEmbedder({ cacheDir: values['cache-dir'] ? resolve(values['cache-dir']) : undefined, log: console.log });
  const { engine, config } = model;
  let failures = 0;
  const vectors: Record<string, number[]> = {};
  const times: number[] = [];

  console.log(`모델 로드 ${model.loadMs}ms`);
  for (const s of EMBEDDING_SENTENCES) {
    const t0 = performance.now();
    const vector = s.kind === 'query' ? await engine.embedQuery(s.text) : (await engine.embedDocument({ text: s.text })).vector;
    const ms = performance.now() - t0;
    times.push(ms);
    vectors[s.id] = vector;
    const check = checkEmbedding(vector, { dimension: config.dimension, normTolerance: config.verify.normTolerance, expectNormalized: config.normalize });
    if (!check.ok) failures += 1;
    console.log(`${check.ok ? 'OK  ' : 'FAIL'} ${s.id.padEnd(8)} dim=${vector.length} norm=${check.norm.toFixed(6)} ${ms.toFixed(0)}ms${check.ok ? '' : ` — ${check.problems.join("; ")}`}`);
  }

  const get = (id: string): number[] => vectors[id] ?? [];
  const sim = (a: string, b: string): number => cosine(get(a), get(b));
  console.log('\n의미 점검');
  console.log(`  유사(sim-q, sim-d)      ${sim('sim-q', 'sim-d').toFixed(4)}`);
  console.log(`  무관(sim-q, unrel-d)    ${sim('sim-q', 'unrel-d').toFixed(4)}`);
  console.log(`  코드(code-q, code-d)    ${sim('code-q', 'code-d').toFixed(4)}`);
  console.log(`  동일(same-a, same-b)    ${sim('same-a', 'same-b').toFixed(6)}`);
  if (sim('sim-q', 'sim-d') <= sim('sim-q', 'unrel-d')) {
    console.log('FAIL 유사 문장의 유사도가 무관 문장보다 높지 않습니다.');
    failures += 1;
  }
  if (sim('same-a', 'same-b') < 0.9999) {
    console.log('FAIL 동일 문장의 벡터가 다릅니다.');
    failures += 1;
  }
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  console.log(`\n평균 임베딩 시간 ${avg.toFixed(0)}ms (문장 ${times.length}개, 최대 ${Math.max(...times).toFixed(0)}ms)`);

  if (values.out) {
    const file: VectorFile = { environment: 'node', model: `${config.model.repo}@${config.model.revision}`, vectors };
    writeFileSync(resolve(values.out), JSON.stringify(file), 'utf-8');
    console.log(`Node 벡터 저장: ${resolve(values.out)}`);
  }

  if (values['browser-json']) {
    const browser = JSON.parse(readFileSync(resolve(values['browser-json']), 'utf-8')) as VectorFile;
    console.log(`\nNode ↔ 브라우저 (기준 cosine ≥ ${config.verify.nodeBrowserMinCosine})`);
    for (const s of EMBEDDING_SENTENCES) {
      const b = browser.vectors[s.id];
      if (!b) {
        console.log(`FAIL ${s.id}: 브라우저 벡터 없음`);
        failures += 1;
        continue;
      }
      const c = cosine(get(s.id), b);
      const ok = Number.isFinite(c) && c >= config.verify.nodeBrowserMinCosine;
      if (!ok) failures += 1;
      console.log(`${ok ? 'OK  ' : 'FAIL'} ${s.id.padEnd(8)} cosine=${c.toFixed(6)}`);
    }
  }

  await model.dispose();
  console.log(failures === 0 ? '\n모든 점검 통과' : `\n실패 ${failures}건`);
  return failures === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
