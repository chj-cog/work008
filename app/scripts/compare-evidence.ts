/**
 * 근거 보존 정책 오프라인 비교: npm run compare:evidence [-- --out <dir>]
 * LLM·임베딩 모델·서버 주소가 필요 없다. 결과를 experiments/ 에 저장한다(기존 결과 파일은 건드리지 않는다).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { compareAll, renderComparison } from './lib/evidenceCompare';

const { values } = parseArgs({ options: { out: { type: 'string' } } });
const rows = compareAll();
const md = renderComparison(rows);
console.log(md);
const dir = resolve(values.out ?? resolve('..', 'experiments'));
mkdirSync(dir, { recursive: true });
const base = resolve(dir, `a8-evidence-policy-compare-${new Date().toISOString().replace(/[:.]/g, '-')}`);
writeFileSync(`${base}.md`, md);
writeFileSync(`${base}.json`, JSON.stringify(rows, null, 2));
console.log(`\n저장: ${base}.md / .json`);
