/**
 * Judge 응답 스키마 검증. 형식이 맞지 않으면 실패로 돌려주며 누락 필드를 임의로 채우지 않는다.
 * 유효 범위: 항목 판정 ∈ {pass,fail,na,unsure}, score ∈ 정수 1~5, issueKind ∈ 5종, comment 1~800자,
 * missingConditions·unsupportedClaims는 문자열 배열(최대 10개, 항목당 200자 이하). 정의되지 않은 키는 무시(저장하지 않음).
 */
import { COMMENT_MAX, ISSUE_KINDS, JUDGE_CRITERIA, LIST_ITEM_MAX, LIST_MAX, SCORE_MAX, SCORE_MIN, VERDICTS, type IssueKind, type JudgeBiasNote, type JudgeVerdict, type Verdict } from './types';

export interface SchemaIssue {
  path: string;
  code: 'missing' | 'type' | 'enum' | 'range' | 'length';
  message: string;
}

export type VerdictParse = { ok: true; verdict: JudgeVerdict } | { ok: false; issues: SchemaIssue[] };

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseJudgeVerdict(value: unknown): VerdictParse {
  const issues: SchemaIssue[] = [];
  if (!isRec(value)) return { ok: false, issues: [{ path: '$', code: 'type', message: 'Judge 응답은 JSON 객체여야 합니다.' }] };

  const out: Partial<Record<(typeof JUDGE_CRITERIA)[number], Verdict>> = {};
  for (const k of JUDGE_CRITERIA) {
    const v = value[k];
    if (v === undefined) issues.push({ path: k, code: 'missing', message: `${k} 필드가 없습니다.` });
    else if (typeof v !== 'string') issues.push({ path: k, code: 'type', message: `${k}는 문자열이어야 합니다.` });
    else if (!VERDICTS.includes(v as Verdict)) issues.push({ path: k, code: 'enum', message: `${k}는 ${VERDICTS.join('|')} 중 하나여야 합니다.` });
    else out[k] = v as Verdict;
  }

  let score = 0;
  if (value.score === undefined) issues.push({ path: 'score', code: 'missing', message: 'score 필드가 없습니다.' });
  else if (typeof value.score !== 'number' || !Number.isFinite(value.score)) issues.push({ path: 'score', code: 'type', message: 'score는 숫자여야 합니다.' });
  else if (!Number.isInteger(value.score) || value.score < SCORE_MIN || value.score > SCORE_MAX) issues.push({ path: 'score', code: 'range', message: `score는 ${SCORE_MIN}~${SCORE_MAX}의 정수여야 합니다.` });
  else score = value.score;

  let issueKind: IssueKind = 'unclear';
  if (value.issueKind === undefined) issues.push({ path: 'issueKind', code: 'missing', message: 'issueKind 필드가 없습니다.' });
  else if (typeof value.issueKind !== 'string' || !ISSUE_KINDS.includes(value.issueKind as IssueKind)) issues.push({ path: 'issueKind', code: 'enum', message: `issueKind는 ${ISSUE_KINDS.join('|')} 중 하나여야 합니다.` });
  else issueKind = value.issueKind as IssueKind;

  const list = (key: 'missingConditions' | 'unsupportedClaims'): string[] => {
    const v = value[key];
    if (v === undefined) {
      issues.push({ path: key, code: 'missing', message: `${key} 필드가 없습니다.` });
      return [];
    }
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
      issues.push({ path: key, code: 'type', message: `${key}는 문자열 배열이어야 합니다.` });
      return [];
    }
    if (v.length > LIST_MAX || v.some((x: string) => x.length > LIST_ITEM_MAX)) {
      issues.push({ path: key, code: 'length', message: `${key}는 최대 ${LIST_MAX}개, 항목당 ${LIST_ITEM_MAX}자 이하여야 합니다.` });
      return [];
    }
    return v as string[];
  };
  const missingConditions = list('missingConditions');
  const unsupportedClaims = list('unsupportedClaims');

  let comment = '';
  if (value.comment === undefined) issues.push({ path: 'comment', code: 'missing', message: 'comment 필드가 없습니다.' });
  else if (typeof value.comment !== 'string') issues.push({ path: 'comment', code: 'type', message: 'comment는 문자열이어야 합니다.' });
  else if (value.comment.trim().length === 0 || value.comment.length > COMMENT_MAX) issues.push({ path: 'comment', code: 'length', message: `comment는 1~${COMMENT_MAX}자여야 합니다.` });
  else comment = value.comment;

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    verdict: {
      grounded: out.grounded as Verdict,
      noHalluc: out.noHalluc as Verdict,
      cited: out.cited as Verdict,
      refusal: out.refusal as Verdict,
      modelMatch: out.modelMatch as Verdict,
      safety: out.safety as Verdict,
      score,
      issueKind,
      missingConditions,
      unsupportedClaims,
      comment,
    },
  };
}

/** 스키마는 맞지만 판정끼리 모순되는 경우의 경고(판정값은 바꾸지 않는다. 대시보드·사람 검토용). */
export function consistencyWarnings(v: JudgeVerdict): string[] {
  const w: string[] = [];
  const fails = JUDGE_CRITERIA.filter((k) => v[k] === 'fail');
  if (fails.length > 0 && v.score >= 4) w.push(`항목 ${fails.join(', ')}이(가) fail인데 score가 ${v.score}입니다.`);
  if (fails.length === 0 && v.score <= 2) w.push(`fail 항목이 없는데 score가 ${v.score}입니다.`);
  if (v.issueKind === 'none' && (fails.length > 0 || v.missingConditions.length > 0 || v.unsupportedClaims.length > 0)) w.push('issueKind=none인데 fail 항목 또는 누락·근거 없는 주장 목록이 있습니다.');
  if (v.issueKind !== 'none' && v.issueKind !== 'unclear' && fails.length === 0 && v.missingConditions.length === 0 && v.unsupportedClaims.length === 0) w.push(`issueKind=${v.issueKind}인데 fail 항목·목록이 비어 있습니다.`);
  if (v.noHalluc === 'pass' && v.unsupportedClaims.length > 0) w.push('noHalluc=pass인데 unsupportedClaims가 있습니다.');
  if (v.grounded === 'pass' && v.missingConditions.length > 0) w.push('grounded=pass인데 missingConditions가 있습니다.');
  return w;
}

function family(model: string): string {
  const m = model.toLowerCase().split('/').pop() ?? '';
  return (m.match(/^[a-z]+/) ?? [''])[0];
}

/** 생성기와 Judge가 같거나 비슷한 모델이면 자기 평가 편향(관대한 판정 등) 가능성을 기록한다. 편향 크기는 측정하지 않는다. */
export function biasNote(generationModel: string | null | undefined, judgeModel: string): JudgeBiasNote {
  if (!generationModel) return 'unknown';
  const a = generationModel.trim().toLowerCase();
  const b = judgeModel.trim().toLowerCase();
  if (a === b) return 'same_model';
  const fa = family(a);
  return fa !== '' && fa === family(b) ? 'similar_model' : 'different_model';
}
