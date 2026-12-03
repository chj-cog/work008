/**
 * 필수 조건 검증 오프라인 비교(E4): npm run compare:conditions -- [--only R4] [--out <dir>] [<라벨=결과.json> ...]
 * 인자가 없으면 기록된 R4 실서버 결과(v1 06:33Z·v2 06:30:21Z 필수 5건 + v1 06:30:09Z 추가 표본)를 쓴다.
 * LLM·임베딩·서버 주소가 필요 없다. 입력 결과 파일은 읽기만 하고 결과는 새 파일로 experiments/에 저장한다.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { compareSaved, loadSaved, renderConditionCompare } from './lib/conditionCompare';

const { values, positionals } = parseArgs({ options: { only: { type: 'string' }, out: { type: 'string' } }, allowPositionals: true });
const only = values.only ?? 'R4';
const dir = resolve(values.out ?? resolve('..', 'experiments'));
const defaults: [string, string][] = [
  ['v1 필수', 'a8-rag-live-2026-12-03T06-33-46-038Z.json'],
  ['v2 필수', 'a8-rag-live-2026-12-03T06-30-21-293Z.json'],
  ['v1 추가 표본', 'a8-rag-live-2026-12-03T06-30-09-254Z.json'],
];
const targets = positionals.length > 0 ? positionals.map((p) => p.split('=') as [string, string]) : defaults.map(([l, f]) => [l, resolve(dir, f)] as [string, string]);
const inputs = targets.map(([label, path]) => loadSaved(path as string, label as string, only));
const rows = compareSaved(inputs);
const md = renderConditionCompare(rows);
console.log(md);
mkdirSync(dir, { recursive: true });
const base = resolve(dir, `a8-condition-compare-${new Date().toISOString().replace(/[:.]/g, '-')}`);
writeFileSync(`${base}.md`, md);
writeFileSync(`${base}.json`, JSON.stringify(rows.map((r) => ({ ...r, generatedText: undefined })), null, 2));
console.log(`\n저장: ${base}.md / .json`);
