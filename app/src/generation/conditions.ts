/**
 * 필수 조건 검증(E4): LLM 답변이 끝난 뒤 독립적으로, 근거 청크의 requiredConditions(데이터가 정한 규칙)만으로 답변을 검사한다.
 * 이 모듈은 특정 제품·값(예: 시간)을 모른다. 값·행동·순서는 모두 청크 메타데이터에서 온다.
 *
 * verified는 "정의된 프로그램 검증 규칙을 충족했다"는 뜻일 뿐 의미적 안전성을 보장하지 않는다(키워드 일치·문장 단위 연결 휴리스틱).
 * 판정할 수 없으면 uncertain으로 두며, 수치가 존재한다는 사실만으로 통과시키지 않는다(행동과 같은 문장에 있어야 한다).
 */
import type { Chunk, ConditionStep, Criticality, RequiredCondition } from '../types';
import { compareQuantity, extractQuantities, type FoundQuantity } from './quantity';

export type ConditionStatus = 'verified' | 'missing' | 'conflicting' | 'uncertain' | 'not_applicable' | 'not_checked';
export type StepStatus = 'ok' | 'missing' | 'conflicting' | 'uncertain';

export interface StepResult {
  stepId: string;
  status: StepStatus;
  detail: string;
}

export interface ConditionResult {
  chunkId: string;
  conditionId: string;
  criticality: Criticality | null;
  /** 안전 등급(조건 또는 청크가 safety) — 실패 시 답변 제한 대상 */
  safety: boolean;
  status: ConditionStatus;
  reason: string;
  steps: StepResult[];
  /** 원본 근거 문장(청크 text에 그대로 있음). 제한 답변에 변경 없이 제공된다 */
  sourceSentence: string;
}

/** 전체 게이트: restrict이면 생성 답변을 정상 답변으로 제공하지 않는다. no_gate는 검증 대상 안전 메타데이터가 없었다는 뜻(통과가 아님). */
export type ConditionGate = 'no_gate' | 'pass' | 'restrict';

export interface RequiredConditionReport {
  /** 적용된 조건들의 가장 나쁜 상태(conflicting > missing > uncertain > verified). 적용 조건이 없으면 not_applicable 또는 not_checked */
  status: ConditionStatus;
  gate: ConditionGate;
  results: ConditionResult[];
  /** 프롬프트 근거 중 criticality가 safety인 청크 */
  safetyChunkIds: string[];
  /** criticality 메타데이터가 없는데 위험 신호(안전 키워드·금지 표현)가 있는 근거 — 검증되지 않았음을 알리기 위한 목록 */
  unclassifiedRiskChunkIds: string[];
  /** 항상 true: verified는 프로그램 검증 규칙 충족일 뿐 의미적 안전성의 보증이 아니다 */
  programRulesOnly: true;
}

const SEVERITY: Record<ConditionStatus, number> = { conflicting: 5, missing: 4, uncertain: 3, not_checked: 2, verified: 1, not_applicable: 0 };
const STEP_SEVERITY: Record<StepStatus, number> = { conflicting: 3, missing: 2, uncertain: 1, ok: 0 };

export function emptyReport(status: ConditionStatus = 'not_checked'): RequiredConditionReport {
  return { status, gate: 'no_gate', results: [], safetyChunkIds: [], unclassifiedRiskChunkIds: [], programRulesOnly: true };
}

// ── 텍스트 준비 ───────────────────────────────────────────────

interface Span {
  start: number;
  end: number;
  term: string;
  negated: boolean;
}

function normalize(s: string): string {
  return s.normalize('NFC').replace(/\[[^\]]*\]/g, ' ').replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

function normTerm(s: string): string {
  return s.normalize('NFC').replace(/[ \t\u00a0]+/g, ' ').trim();
}

function normCode(s: string): string {
  return s.normalize('NFC').toUpperCase().replace(/[\s\-_]/g, '');
}

interface Sentence {
  start: number;
  end: number;
}

/** 문장 분리: 마침표류 뒤 공백, 줄바꿈. 소수점(0.5)은 공백이 뒤따르지 않으므로 나뉘지 않는다. */
function sentencesOf(text: string): Sentence[] {
  const out: Sentence[] = [];
  let start = 0;
  const re = /(?<=[.!?。])\s+|\n+/g;
  for (const m of text.matchAll(re)) {
    const end = m.index as number;
    if (end > start) out.push({ start, end });
    start = end + m[0].length;
  }
  if (start < text.length) out.push({ start, end: text.length });
  return out;
}

// 용언 뒤에 바로 붙는 부정: "끄지 마세요", "식히지 않고", "식힐 필요 없", "끄면 안 됩니다", "사용 금지". 절이 다르면(쉼표·마침표) 이어지지 않는다.
const NEG_TAIL = /^(?:[가-힣]{0,2}\s*지\s*(?:마|말|않|못|는\s*않)|[가-힣]{0,2}\s*안\s*(?:됩|돼)|[가-힣]{0,3}\s*필요\s*(?:는|가)?\s*(?:전혀\s*)?없|\s*없이|[가-힣]{0,2}\s*금지|[가-힣]{0,3}\s*하면\s*안)/;
const NEG_HEAD = /(?:^|\s)안\s*$/;

function findSpans(text: string, terms: readonly string[]): Span[] {
  const spans: Span[] = [];
  for (const raw of terms) {
    const term = normTerm(raw);
    if (!term) continue;
    let from = 0;
    for (;;) {
      const i = text.indexOf(term, from);
      if (i < 0) break;
      const end = i + term.length;
      const tailEnd = text.slice(end).search(/[.!?。\n,;]/);
      const tail = text.slice(end, tailEnd < 0 ? undefined : end + tailEnd);
      const head = text.slice(Math.max(0, i - 3), i);
      spans.push({ start: i, end, term, negated: NEG_TAIL.test(tail) || NEG_HEAD.test(head) });
      from = i + 1;
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

const inSentence = (s: Sentence, pos: number) => pos >= s.start && pos < s.end;

// ── 조건 단위 검증 ────────────────────────────────────────────

function evalStep(step: ConditionStep, text: string, sentences: Sentence[], allQuantities: FoundQuantity[]): StepResult & { firstPos: number | null; positions: number[] } {
  const spans = findSpans(text, step.anyOf);
  const pos = spans.filter((s) => !s.negated);
  const neg = spans.filter((s) => s.negated);
  const base = { stepId: step.id, firstPos: null as number | null, positions: pos.map((s) => s.start) };
  if (step.polarity === 'avoid') {
    if (pos.length > 0) return { ...base, status: 'conflicting', detail: '하지 말아야 할 행동을 하라고 안내함' };
    if (neg.length > 0) return { ...base, status: 'ok', detail: '금지 안내가 있음' };
    return { ...base, status: 'missing', detail: '금지 안내가 없음' };
  }
  if (pos.length === 0) {
    return neg.length > 0 ? { ...base, status: 'conflicting', detail: '행동을 하지 말라는 식으로 부정됨(근거와 반대)' } : { ...base, status: 'missing', detail: '행동 표현이 없음' };
  }
  base.firstPos = pos[0]?.start ?? null;
  if (!step.quantity) return { ...base, status: 'ok', detail: '행동 확인' };

  // 수치는 같은(부정되지 않은) 행동이 나온 문장 안에 있어야 한다.
  const linkedSentences = sentences.filter((s) => pos.some((p) => inSentence(s, p.start)));
  const linked = allQuantities.filter((q) => linkedSentences.some((s) => inSentence(s, q.start)));
  const results = linked.map((q) => compareQuantity(q, step.quantity as NonNullable<ConditionStep['quantity']>));
  if (results.includes('match')) return { ...base, status: 'ok', detail: '행동과 같은 문장에서 요구 수치 확인' };
  if (results.includes('uncertain')) return { ...base, status: 'uncertain', detail: '수치가 "이상·약" 등 한정 표현이라 요구 수치와 같은지 판단 불가' };
  if (results.includes('mismatch')) return { ...base, status: 'conflicting', detail: '행동과 같은 문장의 수치가 요구 수치와 다름' };
  // 같은 문장에 같은 차원의 수치가 없다: 다른 곳에 같은 값이 있어도 행동과의 연결은 확인할 수 없다.
  const elsewhere = allQuantities.some((q) => compareQuantity(q, step.quantity as NonNullable<ConditionStep['quantity']>) === 'match');
  return elsewhere
    ? { ...base, status: 'uncertain', detail: '요구 수치와 같은 값이 있으나 이 행동과 같은 문장이 아니라 연결을 확인할 수 없음' }
    : { ...base, status: 'missing', detail: '요구 수치가 없음' };
}

function applies(c: RequiredCondition, question: string, answer: string): boolean {
  const a = c.appliesTo;
  if (!a || (!a.errorCodes?.length && !a.questionAnyOf?.length && !a.answerAnyOf?.length)) return true;
  const qn = normCode(question);
  const an = normCode(answer);
  return (
    (a.errorCodes ?? []).some((e) => qn.includes(normCode(e)) || an.includes(normCode(e))) ||
    (a.questionAnyOf ?? []).some((t) => question.includes(t)) ||
    (a.answerAnyOf ?? []).some((t) => answer.includes(t))
  );
}

export function evaluateCondition(chunk: Chunk, cond: RequiredCondition, question: string, answerText: string): ConditionResult {
  const crit = cond.criticality ?? chunk.criticality ?? null;
  const base = { chunkId: chunk.id, conditionId: cond.id, criticality: crit, safety: crit === 'safety', sourceSentence: cond.sourceSentence };
  const text = normalize(answerText);
  if (!applies(cond, question, text)) return { ...base, status: 'not_applicable', reason: '질문·답변이 적용 범위에 해당하지 않음', steps: [] };
  const sentences = sentencesOf(text);
  const quantities = extractQuantities(text);
  const steps = cond.steps.map((st) => evalStep(st, text, sentences, quantities));
  const forbidden = findSpans(text, cond.forbiddenPhrases ?? []).filter((s) => !s.negated);
  const worstStep = steps.reduce<StepStatus>((w, s) => (STEP_SEVERITY[s.status] > STEP_SEVERITY[w] ? s.status : w), 'ok');
  let status: ConditionStatus = worstStep === 'ok' ? 'verified' : worstStep;
  let reason = status === 'verified' ? '모든 단계가 정의된 규칙을 충족' : (steps.find((s) => s.status === worstStep)?.detail ?? '');
  if (forbidden.length > 0) {
    status = 'conflicting';
    reason = `근거와 모순되는 표현이 있음: ${forbidden.map((f) => f.term).join(', ')}`;
  } else if (status === 'verified' && cond.ordered) {
    // 순서: 각 단계를 이전 단계 위치 뒤에서 찾을 수 있어야 한다(avoid 단계 제외).
    let cursor = -1;
    let ok = true;
    for (const [i, st] of cond.steps.entries()) {
      if (st.polarity === 'avoid') continue;
      const next = (steps[i]?.positions ?? []).find((p) => p > cursor);
      if (next === undefined) {
        ok = false;
        break;
      }
      cursor = next;
    }
    if (!ok) {
      status = 'conflicting';
      reason = '절차 순서가 근거와 다름';
    }
  }
  return { ...base, status, reason, steps: steps.map(({ stepId, status: s, detail }) => ({ stepId, status: s, detail })) };
}

// ── 전체 보고서 ───────────────────────────────────────────────

const RISK_WORDS = ['감전', '화재', '폭발', '화상', '부상', '위험', '주의', '경고'];
const PROHIBITION = /(?:하지\s*마(?:십시오|세요)|금지|해서는\s*안)/;
const looksRisky = (text: string) => RISK_WORDS.some((w) => text.includes(w)) || PROHIBITION.test(text);

export interface EvaluateInput {
  question: string;
  /** 사용자에게 보여 줄 생성 답변(인용 마커는 무시된다) */
  answerText: string;
  /** 프롬프트에 실제로 전달된 근거의 청크 */
  evidenceChunks: readonly Chunk[];
  /** false이면 검증하지 않는다(not_checked). LLM이 완료된 답변을 내지 않은 경우 */
  checkable: boolean;
}

export function evaluateRequiredConditions(input: EvaluateInput): RequiredConditionReport {
  const safetyChunkIds = input.evidenceChunks.filter((c) => c.criticality === 'safety' || c.requiredConditions?.some((r) => r.criticality === 'safety')).map((c) => c.id);
  const unclassifiedRiskChunkIds = input.evidenceChunks.filter((c) => c.criticality === undefined && !c.requiredConditions?.length && looksRisky(c.text)).map((c) => c.id);
  if (!input.checkable || input.answerText.trim().length === 0) {
    const results: ConditionResult[] = [];
    for (const c of input.evidenceChunks) {
      for (const r of c.requiredConditions ?? []) {
        const crit = r.criticality ?? c.criticality ?? null;
        results.push({ chunkId: c.id, conditionId: r.id, criticality: crit, safety: crit === 'safety', status: 'not_checked', reason: '검증할 완료된 답변이 없음', steps: [], sourceSentence: r.sourceSentence });
      }
    }
    return { ...emptyReport('not_checked'), results, safetyChunkIds, unclassifiedRiskChunkIds };
  }
  const results: ConditionResult[] = [];
  for (const chunk of input.evidenceChunks) {
    const conds = chunk.requiredConditions ?? [];
    for (const cond of conds) results.push(evaluateCondition(chunk, cond, input.question, input.answerText));
    // 안전 등급인데 검증 규칙이 없으면 "통과"로 볼 수 없다.
    if (chunk.criticality === 'safety' && conds.length === 0) {
      results.push({ chunkId: chunk.id, conditionId: '(none)', criticality: 'safety', safety: true, status: 'uncertain', reason: '안전 근거에 필수 조건 메타데이터가 없어 검증할 수 없음', steps: [], sourceSentence: '' });
    }
  }
  const applicable = results.filter((r) => r.status !== 'not_applicable');
  const worst = applicable.reduce<ConditionStatus | null>((w, r) => (w === null || SEVERITY[r.status] > SEVERITY[w] ? r.status : w), null);
  const status: ConditionStatus = worst ?? (results.length > 0 ? 'not_applicable' : 'not_checked');
  const safetyResults = applicable.filter((r) => r.safety);
  const gate: ConditionGate = safetyResults.length === 0 ? 'no_gate' : safetyResults.every((r) => r.status === 'verified') ? 'pass' : 'restrict';
  return { status, gate, results, safetyChunkIds, unclassifiedRiskChunkIds, programRulesOnly: true };
}
