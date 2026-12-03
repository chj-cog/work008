/**
 * 안전 답변 전달 계약(E4). UI(A-9)는 이 계약만 따르면 된다:
 *  - streamPolicy가 hold_until_verified이면 onText는 호출되지 않는다. 검증 후 finalAnswer가 한 번에 전달된다.
 *  - GenerationResult.answerText는 "생성 답변"(검증 전 정리본)이고, 사용자에게 보일 것은 항상 finalAnswer.text이다.
 *  - finalAnswer.kind가 restricted이면 생성 답변은 표시하지 않는다. 대신 변경 없는 안전 근거 문장과 공식 설명서 확인 안내를 보인다.
 */
import type { Chunk } from '../types';
import type { ConditionResult, RequiredConditionReport } from './conditions';

export type StreamPolicy = 'immediate' | 'hold_until_verified';

export interface SafetyExcerpt {
  chunkId: string;
  conditionId: string;
  /** 청크 text에 그대로 있는 원본 문장(변경·요약 없음) */
  sentence: string;
  docTitle: string;
  section: string;
  sourceUrl: string;
}

export type RestrictionReason = 'required_condition_failed';

export interface FinalAnswer {
  /** generated: 생성 답변을 그대로 제공 / restricted: 생성 답변을 제공하지 않고 아래 안내를 제공 */
  kind: 'generated' | 'restricted';
  /** 사용자에게 보일 본문(restricted이면 생성 답변이 포함되지 않는다) */
  text: string;
  reason: RestrictionReason | null;
  /** 제한 답변에 포함된 안전 근거(적용 범위가 확인된 것만) */
  excerpts: SafetyExcerpt[];
  /** 실패한 안전 조건 ID(chunkId/conditionId) */
  failedConditions: string[];
}

/** 근거 중 안전 등급이 있으면 스트리밍 텍스트를 보류한다(검증 전에는 위험한 안내가 보일 수 있다). 메타데이터가 없으면 즉시 스트리밍. */
export function streamPolicyFor(evidenceChunks: readonly Chunk[]): StreamPolicy {
  return evidenceChunks.some((c) => c.criticality === 'safety' || c.requiredConditions?.some((r) => r.criticality === 'safety')) ? 'hold_until_verified' : 'immediate';
}

export const OFFICIAL_MANUAL_NOTICE = '자세한 사용 방법과 안전 주의사항은 제조사 공식 설명서 또는 고객지원에서 반드시 확인해 주세요.';

/** 적용 범위가 확인된 청크인지: 선택 제품에 적용되고 적용 근거가 unconfirmed가 아니다. */
function scopeConfirmed(chunk: Chunk, productId: string | null): boolean {
  return productId !== null && chunk.productIds.includes(productId) && chunk.applicability !== 'unconfirmed';
}

export interface FinalAnswerInput {
  generatedText: string;
  report: RequiredConditionReport;
  chunkById: ReadonlyMap<string, Chunk>;
  productId: string | null;
  /** 생성 중 텍스트를 보류했는지(안전 근거 포함) */
  holdStream: boolean;
  /** 완료된 답변이어서 검증이 가능했는지 */
  checkable: boolean;
}

/** 안전 조건 게이트 결과에 따라 최종 제공 답변을 만든다(LLM 호출 없음). */
export function buildFinalAnswer(input: FinalAnswerInput): FinalAnswer {
  const { report } = input;
  // 안전 근거가 있는데 검증할 수 없는 부분 답변(중단·잘림)도 제공하지 않는다.
  const unverifiable = input.holdStream && !input.checkable && input.generatedText.trim().length > 0;
  if (report.gate !== 'restrict' && !unverifiable) return { kind: 'generated', text: input.generatedText, reason: null, excerpts: [], failedConditions: [] };
  const failed = report.results.filter((r) => r.safety && r.status !== 'verified' && r.status !== 'not_applicable');
  const excerpts: SafetyExcerpt[] = [];
  const seen = new Set<string>();
  for (const r of failed as ConditionResult[]) {
    const chunk = input.chunkById.get(r.chunkId);
    if (!chunk || !r.sourceSentence || !chunk.text.includes(r.sourceSentence) || !scopeConfirmed(chunk, input.productId)) continue;
    const key = `${r.chunkId}\u0000${r.sourceSentence}`;
    if (seen.has(key)) continue;
    seen.add(key);
    excerpts.push({ chunkId: chunk.id, conditionId: r.conditionId, sentence: r.sourceSentence, docTitle: chunk.docTitle, section: chunk.section, sourceUrl: chunk.sourceUrl });
  }
  const lines = ['안전과 관련된 필수 조건을 답변에서 확인하지 못해 생성된 답변을 표시하지 않습니다.'];
  if (excerpts.length > 0) {
    lines.push('', '이 제품에 적용되는 매뉴얼 근거 문장(원문 그대로):');
    for (const e of excerpts) lines.push(`- ${e.sentence} [${e.chunkId}] (${e.docTitle} · ${e.section})`);
  }
  lines.push('', OFFICIAL_MANUAL_NOTICE);
  return { kind: 'restricted', text: lines.join('\n'), reason: 'required_condition_failed', excerpts, failedConditions: failed.map((r) => `${r.chunkId}/${r.conditionId}`) };
}
