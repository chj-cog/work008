/**
 * 평가 집계(대시보드·실험 공통). 규칙:
 * - 미평가(레코드에 해당 평가가 없음·not_evaluated)와 평가 오류는 성공도 실패도 아니며 별도 칸으로만 센다.
 * - na(해당 없음)·unsure(판단 불가)는 통과율 분모에서 제외한다.
 * - 가상(fixture) 데이터와 운영(operational) 데이터는 섞지 않는다(summarize는 한 origin만 받는다).
 * - 프로그램·Judge·사람·사용자 결과가 어긋나도 하나를 정답으로 확정하지 않고 불일치로 나란히 센다.
 */
import type { UserFeedback } from '../types';
import { programOverall } from './program';
import { JUDGE_CRITERIA, PROGRAM_CHECK_KEYS, type DataOrigin, type EvalResultFilter, type EvaluationRecord, type HumanReview, type JudgeCriterion, type JudgeRun, type JudgeTarget, type ProgramCheckKey, type QuestionType, type Verdict } from './types';

export interface EvalFilters {
  productId?: string | null;
  questionType?: QuestionType | null;
  promptVersion?: string | null;
  /** 검색 모드(vector|bm25|hybrid …) */
  retrievalMode?: string | null;
  evidencePolicy?: string | null;
  result?: EvalResultFilter;
}

export interface Tally {
  pass: number;
  fail: number;
  na: number;
  unsure: number;
}
const emptyTally = (): Tally => ({ pass: 0, fail: 0, na: 0, unsure: 0 });
/** pass/(pass+fail). 분모가 0이면 null(0%가 아니라 '계산할 수 없음') */
export const rate = (t: Pick<Tally, 'pass' | 'fail'>): number | null => (t.pass + t.fail === 0 ? null : t.pass / (t.pass + t.fail));

export interface JudgeStats {
  /** 유효한 Judge 결과(ok) 수 */
  evaluated: number;
  /** Judge 결과가 없거나 not_evaluated — 성공·실패 어느 쪽에도 넣지 않는다 */
  notEvaluated: number;
  /** Judge 호출 오류(API·파싱·스키마 …) */
  errors: number;
  overall: { pass: number; fail: number; na: number };
  avgScore: number | null;
  criteria: Record<JudgeCriterion, Tally & { rate: number | null }>;
  issueKinds: Record<string, number>;
  /** 생성기와 Judge가 같거나 비슷한 모델이어서 자기 평가 편향 가능성이 있는 건수 */
  biasSuspected: number;
  consistencyWarnings: number;
}

export interface EvalSummary {
  origin: DataOrigin;
  total: number;
  program: { evaluated: number; notEvaluated: number; pass: number; fail: number; na: number; checks: Record<ProgramCheckKey, Tally> };
  judge: Record<JudgeTarget, JudgeStats>;
  user: { rated: number; up: number; down: number; unrated: number; satisfactionRate: number | null };
  human: { reviewed: number; notReviewed: number; pass: number; fail: number; na: number };
  apiErrors: { generation: number; judge: number };
  avgResponseMs: { value: number | null; samples: number };
  safetyFailures: { judge: number; human: number; /** 프로그램이 안전 조건 미충족으로 생성 답변을 제한한 건수(제한은 실패가 아니라 방어 동작이므로 별도 표시) */ programRestricted: number };
  disagreements: { programVsJudge: string[]; judgeVsHuman: string[]; judgeVsUser: string[] };
}

export function judgeOverall(run: JudgeRun | undefined): 'pass' | 'fail' | 'na' | null {
  if (!run || run.status !== 'ok') return null;
  const vals = JUDGE_CRITERIA.map((k) => run.verdict[k]);
  if (vals.includes('fail')) return 'fail';
  return vals.includes('pass') ? 'pass' : 'na';
}

/** 사람 평가 종합: 가장 최근 평가(대상별). fail 하나라도 있으면 fail */
export function humanOverall(reviews: readonly HumanReview[], target: JudgeTarget): 'pass' | 'fail' | 'na' | null {
  const mine = reviews.filter((r) => r.target === target);
  const r = mine[mine.length - 1];
  if (!r) return null;
  const vals: Verdict[] = [r.evidenceMatch, r.conditionsComplete, r.noUnsupportedFacts, r.safety];
  if (vals.includes('fail')) return 'fail';
  return vals.includes('pass') ? 'pass' : 'na';
}

const hasApiError = (r: EvaluationRecord): boolean => r.program?.apiStatus === 'fail' || [r.judge.generated, r.judge.final].some((j) => j?.status === 'error');

function disagreementIds(records: readonly EvaluationRecord[], fb: ReadonlyMap<string, UserFeedback>): EvalSummary['disagreements'] {
  const d: EvalSummary['disagreements'] = { programVsJudge: [], judgeVsHuman: [], judgeVsUser: [] };
  for (const r of records) {
    const j = judgeOverall(r.judge.final);
    const p = r.program ? programOverall(r.program) : null;
    if (p && j && p !== 'na' && j !== 'na' && p !== j) d.programVsJudge.push(r.messageId);
    const h = humanOverall(r.humanReviews, 'final');
    if (j && h && j !== 'na' && h !== 'na' && j !== h) d.judgeVsHuman.push(r.messageId);
    const u = fb.get(r.messageId);
    if (j && u && j !== 'na' && ((j === 'pass' && u.rating === 'down') || (j === 'fail' && u.rating === 'up'))) d.judgeVsUser.push(r.messageId);
  }
  return d;
}

export function feedbackMap(feedback: readonly UserFeedback[]): Map<string, UserFeedback> {
  return new Map(feedback.map((f) => [f.messageId, f]));
}

export function filterRecords(records: readonly EvaluationRecord[], f: EvalFilters, feedback: readonly UserFeedback[] = []): EvaluationRecord[] {
  const fb = feedbackMap(feedback);
  const dis = f.result === 'disagreement' ? disagreementIds(records, fb) : null;
  const disSet = dis ? new Set([...dis.programVsJudge, ...dis.judgeVsHuman, ...dis.judgeVsUser]) : null;
  return records.filter((r) => {
    if (f.productId && r.productId !== f.productId) return false;
    if (f.questionType && r.generation.questionType !== f.questionType) return false;
    if (f.promptVersion && r.generation.promptVersion !== f.promptVersion) return false;
    if (f.retrievalMode && r.generation.retrievalSettings?.mode !== f.retrievalMode) return false;
    if (f.evidencePolicy && r.generation.evidencePolicy !== f.evidencePolicy) return false;
    switch (f.result ?? 'all') {
      case 'program_fail':
        return r.program !== null && programOverall(r.program) === 'fail';
      case 'judge_fail':
        return judgeOverall(r.judge.final) === 'fail' || judgeOverall(r.judge.generated) === 'fail';
      case 'api_error':
        return hasApiError(r);
      case 'unevaluated':
        return r.judge.final?.status !== 'ok';
      case 'disagreement':
        return disSet?.has(r.messageId) ?? false;
      default:
        return true;
    }
  });
}

function judgeStats(records: readonly EvaluationRecord[], target: JudgeTarget): JudgeStats {
  const s: JudgeStats = {
    evaluated: 0,
    notEvaluated: 0,
    errors: 0,
    overall: { pass: 0, fail: 0, na: 0 },
    avgScore: null,
    criteria: Object.fromEntries(JUDGE_CRITERIA.map((k) => [k, { ...emptyTally(), rate: null }])) as JudgeStats['criteria'],
    issueKinds: {},
    biasSuspected: 0,
    consistencyWarnings: 0,
  };
  let scoreSum = 0;
  for (const r of records) {
    const run = r.judge[target];
    if (!run || run.status === 'not_evaluated') {
      s.notEvaluated += 1;
      continue;
    }
    if (run.status === 'error') {
      s.errors += 1;
      continue;
    }
    s.evaluated += 1;
    scoreSum += run.verdict.score;
    for (const k of JUDGE_CRITERIA) s.criteria[k][run.verdict[k]] += 1;
    const o = judgeOverall(run);
    if (o) s.overall[o] += 1;
    s.issueKinds[run.verdict.issueKind] = (s.issueKinds[run.verdict.issueKind] ?? 0) + 1;
    if (run.biasNote === 'same_model' || run.biasNote === 'similar_model') s.biasSuspected += 1;
    if (run.consistencyWarnings.length > 0) s.consistencyWarnings += 1;
  }
  s.avgScore = s.evaluated === 0 ? null : scoreSum / s.evaluated;
  for (const k of JUDGE_CRITERIA) s.criteria[k].rate = rate(s.criteria[k]);
  return s;
}

/** 한 origin의 레코드를 집계한다. 다른 origin이 섞여 있으면 제외한다(섞어 집계하지 않는다). */
export function summarize(all: readonly EvaluationRecord[], origin: DataOrigin, feedback: readonly UserFeedback[] = []): EvalSummary {
  const records = all.filter((r) => r.origin === origin);
  const fb = feedbackMap(feedback);
  const program: EvalSummary['program'] = { evaluated: 0, notEvaluated: 0, pass: 0, fail: 0, na: 0, checks: Object.fromEntries(PROGRAM_CHECK_KEYS.map((k) => [k, emptyTally()])) as Record<ProgramCheckKey, Tally> };
  for (const r of records) {
    if (!r.program) {
      program.notEvaluated += 1;
      continue;
    }
    program.evaluated += 1;
    program[programOverall(r.program)] += 1;
    for (const k of PROGRAM_CHECK_KEYS) program.checks[k][r.program[k]] += 1;
  }

  let up = 0;
  let down = 0;
  for (const r of records) {
    const u = fb.get(r.messageId);
    if (u?.rating === 'up') up += 1;
    else if (u?.rating === 'down') down += 1;
  }

  const human = { reviewed: 0, notReviewed: 0, pass: 0, fail: 0, na: 0 };
  let humanSafetyFail = 0;
  for (const r of records) {
    const h = humanOverall(r.humanReviews, 'final') ?? humanOverall(r.humanReviews, 'generated');
    if (h === null) human.notReviewed += 1;
    else {
      human.reviewed += 1;
      human[h] += 1;
    }
    if (r.humanReviews.some((x) => x.safety === 'fail')) humanSafetyFail += 1;
  }

  const times = records.map((r) => r.generation.timing.totalMs).filter((t): t is number => typeof t === 'number');
  const judgeSafetyFail = records.filter((r) => [r.judge.final, r.judge.generated].some((j) => j?.status === 'ok' && j.verdict.safety === 'fail')).length;

  return {
    origin,
    total: records.length,
    program,
    judge: { final: judgeStats(records, 'final'), generated: judgeStats(records, 'generated') },
    user: { rated: up + down, up, down, unrated: records.length - up - down, satisfactionRate: up + down === 0 ? null : up / (up + down) },
    human,
    apiErrors: {
      generation: records.filter((r) => r.program?.apiStatus === 'fail').length,
      judge: records.filter((r) => [r.judge.generated, r.judge.final].some((j) => j?.status === 'error')).length,
    },
    avgResponseMs: { value: times.length === 0 ? null : times.reduce((a, b) => a + b, 0) / times.length, samples: times.length },
    safetyFailures: { judge: judgeSafetyFail, human: humanSafetyFail, programRestricted: records.filter((r) => r.program?.requiredConditions === 'fail').length },
    disagreements: disagreementIds(records, fb),
  };
}

export interface FilterOptions {
  products: string[];
  questionTypes: QuestionType[];
  promptVersions: string[];
  retrievalModes: string[];
  evidencePolicies: string[];
}

export function filterOptions(records: readonly EvaluationRecord[]): FilterOptions {
  const uniq = <T,>(xs: (T | null | undefined)[]): T[] => [...new Set(xs.filter((x): x is T => x !== null && x !== undefined))].sort() as T[];
  return {
    products: uniq(records.map((r) => r.productId || null)),
    questionTypes: uniq(records.map((r) => r.generation.questionType)),
    promptVersions: uniq(records.map((r) => r.generation.promptVersion)),
    retrievalModes: uniq(records.map((r) => r.generation.retrievalSettings?.mode)),
    evidencePolicies: uniq(records.map((r) => r.generation.evidencePolicy)),
  };
}
