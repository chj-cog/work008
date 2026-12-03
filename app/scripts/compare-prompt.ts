/**
 * 프롬프트 버전 길이·예산 비교(오프라인): npm run compare:prompt -- [<결과.json>] [--versions answer.v1,answer.v2]
 * 결과 파일을 주면 그 실행에서 프롬프트에 들어간 근거 ID를 쓰고, 없으면 시나리오의 기대 근거 ID를 쓴다. 입력 파일은 읽기만 한다.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { compareVersions, renderPromptCompare } from './lib/promptCompare';

const { values, positionals } = parseArgs({ options: { versions: { type: 'string' }, out: { type: 'string' } }, allowPositionals: true });
const versions = (values.versions ?? 'answer.v1,answer.v2').split(',').map((x) => x.trim());
let evidence: Record<string, string[]> = {};
let source = '시나리오 기대 근거 ID';
if (positionals[0]) {
  const doc = JSON.parse(readFileSync(resolve(positionals[0]), 'utf-8')) as { scenarios: { id: string; actual: { promptEvidenceIds: string[] } }[] };
  evidence = Object.fromEntries(doc.scenarios.map((s) => [s.id, s.actual.promptEvidenceIds]));
  source = `저장된 실서버 결과 ${basename(positionals[0])}의 프롬프트 근거 ID`;
}
const rows = compareVersions(versions, evidence);
const md = renderPromptCompare(rows, versions, source);
console.log(md);
const dir = resolve(values.out ?? resolve('..', 'experiments'));
mkdirSync(dir, { recursive: true });
const base = resolve(dir, `a8-prompt-compare-${new Date().toISOString().replace(/[:.]/g, '-')}`);
writeFileSync(`${base}.md`, md);
writeFileSync(`${base}.json`, JSON.stringify({ versions, source, rows }, null, 2));
console.log(`\n저장: ${base}.md / .json`);
