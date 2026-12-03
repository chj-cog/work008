/**
 * A. 프로그램 검증 + 평가 레코드·Judge 입력 생성. LLM을 호출하지 않는다.
 * 이 검증은 ID·규칙 수준이다. 인용 ID가 유효하다는 것, 필수 조건 규칙을 충족했다는 것은 답변이 근거와 의미상 맞다는 뜻이 아니다.
 * 레코드에는 질문·답변 원문·API 키·서버 주소를 넣지 않는다(생성 원문은 길이만).
 */
import type { GenerationResult } from '../generation/types';
import type { Product } from '../types';
import type { JudgeSubject } from './judgePrompt';
import type { DataOrigin, EvaluationRecord, GenerationContext, JudgeTarget, ProgramCheck, QuestionType, Verdict } from './types';

const NO_LLM_STATES = new Set(['no_product', 'unsupported_product', 'empty_question', 'question_too_long', 'no_results', 'context_overflow', 'cancelled']);

export function programCheckFromResult(r: GenerationResult): ProgramCheck {
  const inv = r.citations.invalid;
  const invalidIds = inv.map((i) => i.id);
  const wrongProduct = inv.some((i) => i.reason === 'wrong_product') || r.evidence.some((e) => r.productId !== null && e.productId !== r.productId);
  const hasAnyEvidence = r.evidence.length > 0 || r.citations.validIds.length > 0 || inv.length > 0;
  const productMatch: Verdict = !hasAnyEvidence ? 'na' : wrongProduct ? 'fail' : 'pass';
  const citationIdsExist: Verdict = inv.some((i) => i.reason === 'unknown_id') ? 'fail' : r.citations.validIds.length > 0 ? 'pass' : 'na';
  const citationsInPrompt: Verdict = inv.some((i) => i.reason === 'not_in_prompt') ? 'fail' : r.citations.validIds.length > 0 ? 'pass' : 'na';
  const gate = r.requiredConditions.gate;
  const requiredConditions: Verdict = gate === 'restrict' ? 'fail' : gate === 'pass' ? 'pass' : 'na';
  const apiStatus: Verdict = r.state === 'completed' ? 'pass' : NO_LLM_STATES.has(r.state) ? 'na' : 'fail';
  return {
    productMatch,
    citationIdsExist,
    citationsInPrompt,
    requiredConditions,
    apiStatus,
    programRulesOnly: true,
    detail: {
      usedEvidenceIds: [...r.usedEvidenceIds],
      validCitationIds: [...r.citations.validIds],
      invalidCitationIds: invalidIds,
      answerState: r.state,
      conditionStatus: r.requiredConditions.status,
      conditionGate: gate,
      failedConditions: [...r.finalAnswer.failedConditions],
    },
  };
}

/** 프로그램 검증 항목이 하나라도 fail이면 fail, fail 없이 pass가 하나라도 있으면 pass, 전부 na면 na. */
export function programOverall(p: ProgramCheck): 'pass' | 'fail' | 'na' {
  const vals = [p.productMatch, p.citationIdsExist, p.citationsInPrompt, p.requiredConditions, p.apiStatus];
  if (vals.includes('fail')) return 'fail';
  return vals.includes('pass') ? 'pass' : 'na';
}

export interface RecordContext {
  id: string;
  origin: DataOrigin;
  evaluatedAt: string;
  questionType?: QuestionType | null;
}

export function generationContextFromResult(r: GenerationResult, extra: { citationSpec?: string | null; evidencePolicy?: string | null; questionType?: QuestionType | null } = {}): GenerationContext {
  return {
    promptVersion: r.promptVersion || null,
    citationSpec: extra.citationSpec ?? r.citations.spec ?? null,
    evidencePolicy: extra.evidencePolicy ?? r.context?.evidencePolicy ?? null,
    retrievalSettings: r.retrievalSettings,
    generationModel: r.model.reported ?? r.model.requested,
    answerKind: r.state === 'completed' || r.finalAnswer.text !== '' ? r.finalAnswer.kind : null,
    answerState: r.state,
    questionType: extra.questionType ?? null,
    timing: { totalMs: r.timing.totalMs ?? null, firstTokenMs: r.timing.firstTokenMs ?? null },
    generatedTextLength: NO_LLM_STATES.has(r.state) || r.state === 'api_error' ? null : r.answerText.length,
  };
}

/** 대화 결과로 평가 레코드를 만든다(프로그램 검증만 채우고 Judge·사람 평가는 비워 둔다 = 미평가). */
export function buildEvaluationRecord(r: GenerationResult, ctx: RecordContext, extra: { citationSpec?: string | null; evidencePolicy?: string | null } = {}): EvaluationRecord {
  return {
    id: ctx.id,
    messageId: r.messageId,
    productId: r.productId ?? '',
    origin: ctx.origin,
    evaluatedAt: ctx.evaluatedAt,
    generation: generationContextFromResult(r, { ...extra, questionType: ctx.questionType ?? null }),
    program: programCheckFromResult(r),
    judge: {},
    humanReviews: [],
    error: null,
  };
}

/** 결과에서 Judge가 평가할 대상 목록. 제한 답변이면 생성 답변과 최종(제한) 답변을 따로 평가한다. */
export function judgeTargetsFor(r: Pick<GenerationResult, 'finalAnswer' | 'answerText'>): JudgeTarget[] {
  return r.finalAnswer.kind === 'restricted' ? ['generated', 'final'] : ['final'];
}

/** 개발용: 메모리의 GenerationResult(생성 원문 포함)에서 Judge 입력을 만든다. 저장하지 않는다. */
export function judgeSubjectFromResult(r: GenerationResult, product: Product, target: JudgeTarget): JudgeSubject {
  const p = programCheckFromResult(r);
  return {
    messageId: r.messageId,
    target,
    question: r.question,
    product: { id: product.id, displayName: product.displayName, manufacturer: product.manufacturer, modelName: product.modelName },
    evidence: r.evidence.map((e) => ({ chunkId: e.chunkId, docTitle: e.docTitle, section: e.section, modelName: e.modelName, text: e.text })),
    generatedAnswer: r.answerText.length > 0 ? r.answerText : null,
    finalAnswer: { kind: r.finalAnswer.kind, text: r.finalAnswer.text },
    programSummary: {
      citationStatus: r.citations.status,
      validCitationIds: p.detail.validCitationIds,
      invalidCitationIds: p.detail.invalidCitationIds,
      conditionStatus: p.detail.conditionStatus,
      conditionGate: p.detail.conditionGate,
      failedConditions: p.detail.failedConditions,
    },
    generationModel: r.model.reported ?? r.model.requested,
  };
}
