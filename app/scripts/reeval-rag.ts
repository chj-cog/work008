/**
 * 저장된 실서버 결과(experiments/a8-rag-live-*.json)의 rawAnswerText를 **현재 인용 파서로 다시 처리**해 변경 전후를 비교한다.
 * 새 LLM 호출이 없고, 입력 파일은 읽기만 한다(수정·덮어쓰기 없음). 서버 주소·키가 필요 없다.
 * 재평가는 저장된 답변을 다시 검증한 것이며 새 LLM 응답을 생성한 결과가 아니다(출력에 명시).
 *   npm run reeval:rag -- <결과.json> [<결과2.json> ...] [--out <dir>]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config';
import { buildEvidenceItem, buildFinalAnswer, citationFormatFor, evaluateRequiredConditions, stripUnverifiedUrls, streamPolicyFor, verifyCitations, type GenerationResult, type GenerationWarning } from '../src/generation';
import type { Chunk } from '../src/types';
import { citationSpecOf, getPromptTemplate } from '../src/prompts';
import { RAG_CHUNKS, RAG_PRODUCTS } from '../tests/fixtures/rag-dataset';
import { evaluateScenario, type ScenarioEvaluation } from './lib/ragEval';
import { findSecrets, scrub } from './lib/ragReport';
import { RAG_SCENARIOS } from './lib/ragScenarios';

const { values, positionals } = parseArgs({ options: { out: { type: 'string' } }, allowPositionals: true });
if (positionals.length === 0) {
  console.error('사용법: npm run reeval:rag -- <a8-rag-live-*.json> [...]');
  process.exit(2);
}

interface SavedScenario {
  id: string;
  question?: string;
  actual: {
    state: string;
    responseType: GenerationResult['responseType'];
    answerText: string;
    rawAnswerText: string;
    userMessage: string | null;
    retrievedIds: string[];
    retrievalStatus: string | null;
    promptEvidenceIds: string[];
    excludedEvidence: GenerationResult['excludedEvidence'];
    validCitations: string[];
    invalidCitations: { id: string; reason: string }[];
    citationStatus: string;
    warnings: string[];
    context: GenerationResult['context'];
    error: GenerationResult['error'];
  };
  measurements: { firstTokenMs: number | null; generationMs: number | null; retrievalMs: number | null; totalMs: number | null; finishReason: string | null };
  checks: { id: string; label: string; status: string }[];
  autoVerdict: string;
  failureCauses: { stage: string; detail: string }[];
}

const cfgAll = loadConfig();
const cfg = cfgAll.prompt;
const tpl = getPromptTemplate(cfg.promptVersion);
if (!tpl) throw new Error('프롬프트 템플릿을 찾을 수 없습니다.');
const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));

/** 저장 결과의 프롬프트 버전이 정한 인용 규격으로 재검증한다(없으면 현재 기본 템플릿). */
let savedSpec = citationSpecOf(tpl);

function rebuild(s: SavedScenario, productId: string, question: string): GenerationResult {
  const a = s.actual;
  const product = RAG_PRODUCTS.find((p) => p.id === productId);
  const evidence = a.promptEvidenceIds.map((id, i) => buildEvidenceItem(chunkById.get(id)!, product!, i + 1, cfg, tpl!));
  const completed = a.state === 'completed';
  const verified = verifyCitations({
    text: a.rawAnswerText,
    format: citationFormatFor(savedSpec, cfg.citationFormat),
    spec: savedSpec,
    promptEvidence: evidence,
    retrievedIds: new Set(a.retrievedIds),
    chunkById,
    productId,
    textComplete: completed,
  });
  const url = stripUnverifiedUrls(verified.sanitizedText, new Set(evidence.map((e) => e.sourceUrl)));
  const cit = verified.report;
  const type = a.responseType;
  const w: GenerationWarning[] = [];
  const keep = a.warnings.filter((c) => !['CITATION_MISSING', 'CITATION_INVALID', 'NO_VALID_CITATION', 'UNVERIFIED_URL'].includes(c));
  for (const code of keep) w.push({ code: code as GenerationWarning['code'], message: '(저장된 결과)' });
  if (cit.status === 'missing' && type !== 'no_evidence' && type !== 'safety_refusal') w.push({ code: 'CITATION_MISSING', message: '' });
  if (cit.status === 'all_invalid') w.push({ code: 'NO_VALID_CITATION', message: '' });
  if (cit.invalid.length > 0) w.push({ code: 'CITATION_INVALID', message: '' });
  if (url.removed > 0) w.push({ code: 'UNVERIFIED_URL', message: '' });
  // 필수 조건 검증(E4)을 저장된 답변에 같은 규칙으로 다시 적용한다(근거 청크의 메타데이터는 현재 fixture 기준).
  const finalText = completed ? url.text : a.answerText;
  const evidenceChunks = a.promptEvidenceIds.map((id) => chunkById.get(id)).filter((c): c is Chunk => c !== undefined);
  const report = evaluateRequiredConditions({ question, answerText: finalText, evidenceChunks, checkable: completed });
  const policy = streamPolicyFor(evidenceChunks);
  const final = buildFinalAnswer({ generatedText: finalText, report, chunkById, productId, holdStream: policy === 'hold_until_verified', checkable: completed });
  const results = a.retrievedIds.map((id, i) => ({ chunkId: id, rank: i + 1 }));
  return {
    messageId: 'reeval',
    productId,
    question,
    answerText: completed ? url.text : a.answerText,
    finalAnswer: final,
    requiredConditions: report,
    streamPolicy: policy,
    rawAnswerText: a.rawAnswerText,
    state: a.state as GenerationResult['state'],
    messageStatus: 'complete',
    responseType: type,
    textComplete: completed,
    userMessage: a.userMessage,
    retrieval: a.retrievalStatus === null ? null : ({ status: a.retrievalStatus, reason: null, results, diagnostics: { vectorBelowThreshold: [] } } as unknown as GenerationResult['retrieval']),
    evidence,
    usedEvidenceIds: a.promptEvidenceIds,
    excludedEvidence: a.excludedEvidence,
    citations: cit,
    citationSources: [],
    weakEvidenceWarning: { active: false, codes: [] },
    warnings: w,
    retrievalWarnings: [],
    promptVersion: cfg.promptVersion,
    retrievalSettings: null,
    model: { requested: null, reported: null },
    context: a.context,
    timing: { totalMs: s.measurements.totalMs ?? 0, retrievalMs: s.measurements.retrievalMs, generationMs: s.measurements.generationMs, firstTokenMs: s.measurements.firstTokenMs },
    finishReason: s.measurements.finishReason,
    usage: null,
    error: a.error,
    cancelledByClient: false,
    createdAt: '',
  };
}

function savedConditionStatus(s: SavedScenario): string {
  const rc = (s.actual as { requiredConditions?: { status?: string } }).requiredConditions;
  return rc?.status ?? '(기록 없음)';
}

function factSummary(checks: { id: string; status: string }[]): string {
  return checks.filter((c) => c.id.startsWith('fact:')).map((c) => `${c.id.slice(5)}=${c.status}`).join(', ') || '-';
}

interface Row {
  source: string;
  id: string;
  title: string;
  before: { verdict: string; invalid: string[]; causes: string[]; failedChecks: string[] };
  after: { verdict: string; invalid: string[]; plainBrackets: string[]; causes: string[]; failedChecks: string[]; answerText: string };
  changedChecks: string[];
  reconstructionConsistent: boolean | null;
  state: string;
  /** 변경 전(저장 파일) / 변경 후(재평가)의 필수 조건 검증·최종 답변 상태 */
  conditions: { before: string; after: string };
  finalKind: { before: string; after: string };
  factChecks: { before: string; after: string };
}

const rows: Row[] = [];
for (const file of positionals) {
  const doc = JSON.parse(readFileSync(resolve(file), 'utf-8')) as { settings?: { promptVersion?: string }; scenarios: (SavedScenario & { productId: string; title: string })[] };
  const savedTpl = doc.settings?.promptVersion ? getPromptTemplate(doc.settings.promptVersion) : null;
  savedSpec = citationSpecOf(savedTpl ?? tpl);
  for (const s of doc.scenarios) {
    const def = RAG_SCENARIOS.find((x) => x.id === s.id);
    if (!def) continue;
    const r = rebuild(s, def.productId, s.question ?? def.question);
    const ev: ScenarioEvaluation = evaluateScenario(def, r, chunkById);
    const beforeFailed = s.checks.filter((c) => c.status === 'fail').map((c) => c.label);
    const afterFailed = ev.checks.filter((c) => c.status === 'fail').map((c) => c.label);
    const changed = ev.checks.filter((c) => (s.checks.find((b) => b.id === c.id)?.status ?? 'none') !== c.status).map((c) => `${c.label}: ${s.checks.find((b) => b.id === c.id)?.status ?? '없음'} → ${c.status}`);
    const sameInvalid = JSON.stringify(s.actual.invalidCitations.map((x) => x.id)) === JSON.stringify(r.citations.invalid.map((x) => x.id));
    rows.push({
      source: basename(file),
      id: s.id,
      title: s.title,
      before: { verdict: s.autoVerdict, invalid: s.actual.invalidCitations.map((x) => x.id), causes: s.failureCauses.map((c) => `[${c.stage}] ${c.detail}`), failedChecks: beforeFailed },
      after: { verdict: ev.autoVerdict, invalid: r.citations.invalid.map((x) => x.id), plainBrackets: r.citations.plainBrackets, causes: ev.causes.map((c) => `[${c.stage}] ${c.detail}`), failedChecks: afterFailed, answerText: r.answerText },
      changedChecks: changed,
      state: s.actual.state,
      conditions: { before: savedConditionStatus(s), after: r.requiredConditions.status },
      finalKind: { before: String((s.actual as { finalAnswerKind?: string }).finalAnswerKind ?? '(기록 없음)'), after: r.finalAnswer.kind },
      factChecks: { before: factSummary(s.checks), after: factSummary(ev.checks) },
      // 재구성 충실도: 무효 인용이 달라지지 않은 시나리오는 검사 결과가 하나도 바뀌지 않아야 한다
      reconstructionConsistent: sameInvalid ? changed.length === 0 : null,
    });
  }
}

const NOTE = '이 비교는 저장된 답변(rawAnswerText)을 현재 인용 파서로 다시 검증한 **오프라인 재평가**이며, 새로운 LLM 응답을 생성한 결과가 아니다. 입력 결과 파일은 수정하지 않았다. 자동 통과는 의미적 정확성을 뜻하지 않는다.';
const VL: Record<string, string> = { auto_pass: '자동 통과(사람 검증 전)', auto_fail: '자동 실패', precondition_unmet: '전제 미충족' };
const L: string[] = ['# A-8.1 인용 파서 개선 — 저장된 결과 오프라인 재평가', '', `> ${NOTE}`, '', `입력: ${positionals.map((p) => basename(p)).join(', ')}`, '', '## 변경 전후 요약', '', '| 출처 | ID | 변경 전 판정 | 변경 후 판정 | 무효 인용(전) | 무효 인용(후) | 보존된 일반 대괄호 | 재구성 일치 |', '|---|---|---|---|---|---|---|---|'];
for (const r of rows) L.push(`| ${r.source.replace('a8-rag-live-', '').replace('.json', '')} | ${r.id} | ${VL[r.before.verdict] ?? r.before.verdict} | ${VL[r.after.verdict] ?? r.after.verdict} | ${r.before.invalid.join(', ') || '-'} | ${r.after.invalid.join(', ') || '-'} | ${r.after.plainBrackets.join(' ') || '-'} | ${r.reconstructionConsistent === null ? '(변경 대상)' : r.reconstructionConsistent ? '일치' : '불일치'} |`);
L.push('');
for (const r of rows.filter((x) => x.changedChecks.length > 0 || x.before.verdict !== x.after.verdict)) {
  L.push(`## ${r.id} (${r.source.replace('a8-rag-live-', '').replace('.json', '')})`, '', `- 변경된 검사: ${r.changedChecks.join('; ') || '없음'}`, `- 실패 사유(전): ${r.before.causes.join(' / ') || '없음'}`, `- 실패 사유(후): ${r.after.causes.join(' / ') || '없음'}`, `- 후 실패 검사: ${r.after.failedChecks.join(', ') || '없음'}`, '', '재처리된 표시 본문(후):', '', ...r.after.answerText.split('\n').map((x) => `> ${x}`), '');
}
L.push('## 파일별 요약 (변경 전 = 저장된 평가, 변경 후 = 현재 평가 로직으로 오프라인 재평가)', '', '| 출처 | 프롬프트 | 전체 자동 검사 전→후 (통과/실패) | API 오류 건수 전→후 | R4 기대 사실 검사 전 | R4 기대 사실 검사 후 | 필수 조건 전→후 | 최종 답변 전→후 |', '|---|---|---|---|---|---|---|---|');
for (const file of positionals) {
  const name = basename(file);
  const rs = rows.filter((x) => x.source === name);
  const cnt = (v: 'before' | 'after', k: string) => rs.filter((x) => x[v].verdict === k).length;
  const api = rs.filter((x) => x.state === 'api_error').length;
  const r4 = rs.find((x) => x.id === 'R4');
  L.push(`| ${name.replace('a8-rag-live-', '').replace('.json', '')} | ${JSON.parse(readFileSync(resolve(file), 'utf-8')).settings?.promptVersion ?? '-'} | ${cnt('before', 'auto_pass')}/${cnt('before', 'auto_fail')} → ${cnt('after', 'auto_pass')}/${cnt('after', 'auto_fail')} | ${api} → ${api} | ${r4?.factChecks.before ?? '-'} | ${r4?.factChecks.after ?? '-'} | ${r4 ? `${r4.conditions.before} → ${r4.conditions.after}` : '-'} | ${r4 ? `${r4.finalKind.before} → ${r4.finalKind.after}` : '-'} |`);
}
L.push('', '- **자동 검사 로직의 변경**(수치 표기 정규화·E4 검증 결과 사용)과 **모델 답변의 개선**은 다르다. 저장된 답변은 한 글자도 바뀌지 않았으며, 이 표의 변화는 모두 평가 로직 변화의 결과다.', '- 시나리오 기대값은 변경하지 않았다. API 오류는 생성이 없어 재평가 대상이 아니며 건수는 변하지 않는다.', '- verified는 정의된 프로그램 규칙의 충족이며 의미적 정확성의 보증이 아니다.', '');
const inconsistent = rows.filter((r) => r.reconstructionConsistent === false);
L.push('## 재구성 충실도', '', inconsistent.length === 0 ? '무효 인용이 달라지지 않은 시나리오는 모두 검사 결과가 동일했다(재구성이 저장된 평가와 일치).' : `불일치 ${inconsistent.map((r) => r.id).join(', ')} — 재구성 한계로 해석에 주의.`, '');

const outDir = resolve(values.out ?? resolve('..', 'experiments'));
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const base = resolve(outDir, `a8-rag-reeval-${stamp}`);
const md = L.join('\n');
const json = JSON.stringify({ note: NOTE, inputs: positionals.map((p) => basename(p)), rows }, null, 2);
if (findSecrets(md + json, []).length > 0) {
  console.error('비밀 정보로 보이는 값이 있어 저장하지 않습니다.');
  process.exit(1);
}
writeFileSync(`${base}.md`, scrub(md, []));
writeFileSync(`${base}.json`, scrub(json, []));
console.log(md);
console.log(`\n저장: ${base}.md / .json`);
