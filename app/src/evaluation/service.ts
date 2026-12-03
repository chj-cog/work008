/**
 * 평가 오케스트레이션. 사용자 모드와 개발 모드를 분리한다.
 * - 사용자 모드(저장소 기반): 저장된 메시지·근거로 평가한다. 생성 원문은 저장하지 않으므로 생성 답변 평가는 'no_generated_text'(미평가)가 된다.
 * - 개발 모드(메모리 기반): GenerationResult(생성 원문 포함)로 생성 답변과 최종 답변을 따로 평가한다. 원문은 저장하지 않고 Judge 입력으로만 쓴다.
 */
import type { GenerationResult } from '../generation/types';
import type { ChatMessage, Product } from '../types';
import type { LlmJudge } from './judge';
import type { JudgeEvidence, JudgeSubject } from './judgePrompt';
import { judgeSubjectFromResult, judgeTargetsFor } from './program';
import type { EvaluationStore } from './store';
import { JUDGE_TARGETS, VERDICTS, type EvaluationRecord, type HumanReview, type JudgeRun, type JudgeTarget, type Verdict } from './types';

export type EvidenceLookup = (chunkId: string) => JudgeEvidence | null;

/** 저장된 평가 레코드와 대화 기록에서 Judge 입력을 만든다(생성 원문 없음). */
export function subjectFromStored(args: { record: EvaluationRecord; message: ChatMessage; question: string; product: Product; evidence: EvidenceLookup; target: JudgeTarget }): JudgeSubject {
  const { record, message, question, product, evidence, target } = args;
  const ev = (record.program?.detail.usedEvidenceIds ?? []).map(evidence).filter((e): e is JudgeEvidence => e !== null);
  const d = record.program?.detail;
  return {
    messageId: record.messageId,
    target,
    question,
    product: { id: product.id, displayName: product.displayName, manufacturer: product.manufacturer, modelName: product.modelName },
    evidence: ev,
    generatedAnswer: null,
    finalAnswer: { kind: message.answerKind === 'restricted' ? 'restricted' : 'generated', text: message.content },
    programSummary: d ? { citationStatus: d.validCitationIds.length > 0 ? 'ok' : 'none', validCitationIds: d.validCitationIds, invalidCitationIds: d.invalidCitationIds, conditionStatus: d.conditionStatus, conditionGate: d.conditionGate, failedConditions: d.failedConditions } : null,
    generationModel: record.generation.generationModel,
  };
}

export interface ReviewInput {
  reviewer: string;
  target: JudgeTarget;
  evidenceMatch: Verdict;
  conditionsComplete: Verdict;
  noUnsupportedFacts: Verdict;
  safety: Verdict;
  reason: string;
}

export function makeHumanReview(input: ReviewInput, meta: { id: string; now: Date }): { ok: true; review: HumanReview } | { ok: false; error: string } {
  const reviewer = input.reviewer.trim();
  if (reviewer.length === 0) return { ok: false, error: '평가자 이름(식별 정보가 아닌 구분용 이름)을 입력하세요.' };
  if (!JUDGE_TARGETS.includes(input.target)) return { ok: false, error: '평가 대상이 올바르지 않습니다.' };
  for (const k of ['evidenceMatch', 'conditionsComplete', 'noUnsupportedFacts', 'safety'] as const) {
    if (!VERDICTS.includes(input[k])) return { ok: false, error: `${k} 값이 올바르지 않습니다.` };
  }
  if (input.reason.length > 1000) return { ok: false, error: '판정 이유는 1000자 이하여야 합니다.' };
  return { ok: true, review: { id: meta.id, reviewer: reviewer.slice(0, 40), createdAt: meta.now.toISOString(), target: input.target, evidenceMatch: input.evidenceMatch, conditionsComplete: input.conditionsComplete, noUnsupportedFacts: input.noUnsupportedFacts, safety: input.safety, reason: input.reason.trim() } };
}

export class EvaluationService {
  constructor(
    private readonly store: EvaluationStore,
    private readonly judge: Pick<LlmJudge, 'judge'> | null,
  ) {}

  /** 사용자 모드: 저장된 메시지를 최종 답변 기준으로 평가한다(생성 답변은 원문이 없어 미평가). */
  async judgeStored(args: { messageId: string; message: ChatMessage; question: string; product: Product; evidence: EvidenceLookup; signal?: AbortSignal }): Promise<JudgeRun[]> {
    if (!this.judge) throw new Error('Judge가 설정되지 않았습니다.');
    const record = await this.store.get(args.messageId);
    if (!record) return [];
    const runs: JudgeRun[] = [];
    for (const target of JUDGE_TARGETS) {
      const run = await this.judge.judge(subjectFromStored({ ...args, record, target }), args.signal);
      // 결과를 저장한 뒤에는 최초 ok 결과가 보존된다(attachJudge). not_evaluated도 기록해 미평가 사유를 남긴다.
      await this.store.attachJudge(args.messageId, run);
      runs.push(run);
    }
    return runs;
  }

  /** 개발 모드: 생성 원문이 있는 결과를 대상별로 평가해 저장소에 붙인다(원문은 저장하지 않음). */
  async judgeResult(result: GenerationResult, product: Product, signal?: AbortSignal): Promise<JudgeRun[]> {
    if (!this.judge) throw new Error('Judge가 설정되지 않았습니다.');
    const wanted = judgeTargetsFor(result);
    const runs: JudgeRun[] = [];
    for (const target of JUDGE_TARGETS) {
      const run: JudgeRun = wanted.includes(target) ? await this.judge.judge(judgeSubjectFromResult(result, product, target), signal) : { status: 'not_evaluated', target, reason: 'not_requested' };
      await this.store.attachJudge(result.messageId, run);
      runs.push(run);
    }
    return runs;
  }

  async addReview(messageId: string, input: ReviewInput, meta: { id: string; now: Date }): Promise<{ ok: true } | { ok: false; error: string }> {
    const made = makeHumanReview(input, meta);
    if (!made.ok) return made;
    return (await this.store.addHumanReview(messageId, made.review)) ? { ok: true } : { ok: false, error: '평가 레코드를 찾을 수 없습니다.' };
  }
}
