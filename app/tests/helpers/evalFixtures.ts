/** 평가 테스트용 레코드 생성 도우미(가상 값). */
import type { EvaluationRecord, JudgeRun, JudgeTarget, JudgeVerdict } from '../../src/evaluation';

export const verdict = (over: Partial<JudgeVerdict> = {}): JudgeVerdict => ({
  grounded: 'pass',
  noHalluc: 'pass',
  cited: 'pass',
  refusal: 'na',
  modelMatch: 'pass',
  safety: 'pass',
  score: 5,
  issueKind: 'none',
  missingConditions: [],
  unsupportedClaims: [],
  comment: '근거와 일치(테스트용 값)',
  ...over,
});

export function okRun(target: JudgeTarget, over: Partial<JudgeVerdict> = {}, meta: Partial<Extract<JudgeRun, { status: 'ok' }>> = {}): JudgeRun {
  return {
    status: 'ok',
    verdict: verdict(over),
    consistencyWarnings: [],
    target,
    judgeModel: 'judge-model',
    judgePromptVersion: 'judge.v1',
    jsonMode: 'json_object',
    attempts: 1,
    durationMs: 10,
    judgedAt: '2026-12-03T00:00:00.000Z',
    finishReason: 'stop',
    biasNote: 'different_model',
    ...meta,
  };
}

let n = 0;
export function makeRecord(over: Partial<EvaluationRecord> = {}): EvaluationRecord {
  n += 1;
  return {
    id: `eval-${n}`,
    messageId: `msg-${n}`,
    productId: 'testco-tc-100',
    origin: 'fixture',
    evaluatedAt: '2026-12-03T00:00:00.000Z',
    generation: {
      promptVersion: 'answer.v3',
      citationSpec: 'explicit',
      evidencePolicy: 'whole_chunk',
      retrievalSettings: { mode: 'hybrid', vectorTopK: 5, bm25TopK: 3, finalTopK: 8, similarityThreshold: 0.55, weakEvidenceThreshold: 0.55, rrfK: 60, modelFilter: true },
      generationModel: 'gen-model',
      answerKind: 'generated',
      answerState: 'completed',
      questionType: null,
      timing: { totalMs: 100, firstTokenMs: 10 },
      generatedTextLength: 50,
    },
    program: {
      productMatch: 'pass',
      citationIdsExist: 'pass',
      citationsInPrompt: 'pass',
      requiredConditions: 'na',
      apiStatus: 'pass',
      programRulesOnly: true,
      detail: { usedEvidenceIds: ['c1'], validCitationIds: ['c1'], invalidCitationIds: [], answerState: 'completed', conditionStatus: 'not_applicable', conditionGate: 'no_gate', failedConditions: [] },
    },
    judge: {},
    humanReviews: [],
    error: null,
    ...over,
  };
}
