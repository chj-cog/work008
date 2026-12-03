/**
 * 화면 표시용 순수 함수 모음 (A-9). 안전 답변 계약:
 * - 사용자에게 보이는 답변 본문은 `finalAnswer`(검증을 마친 값)뿐이다. `answerText`·`rawAnswerText`는 표시·저장·복사에 쓰지 않는다.
 * - 스트리밍 중 텍스트는 검증 전이므로 인용을 클릭 가능한 출처로 보이지 않는다.
 * - 인용 ID가 유효하다는 것은 근거 청크가 실제로 있다는 뜻이며 문장이 근거에 의해 뒷받침된다는 뜻이 아니다(의미 검증 아님).
 */
import { hideIncompleteMarker, type GenerationResult, type GenerationWarning, type StreamPolicy } from '../generation';
import type { ChatMessage, StoredSource, StoredWarning } from '../types';

export const HOLD_NOTICE = '안전과 관련된 안내가 포함될 수 있어 검증을 마친 뒤에 답변을 표시합니다.';

/** 스트리밍 중 화면 텍스트. 보류 정책이면 항상 빈 문자열(생성 중인 글을 보이지 않는다). */
export function streamingDisplay(policy: StreamPolicy | null, fullText: string): string {
  if (policy !== 'immediate') return ''; // null(정책 미확정)도 보류로 취급한다
  // 완성된 마커도 검증 전이므로 지우고, 닫히지 않은 마커 조각은 숨긴다.
  return hideIncompleteMarker(fullText).replace(/\[근거:[^\]\n]*\]/g, '');
}

const CODE_TEXT: Record<string, string> = {
  WEAK_EVIDENCE: '검색된 자료가 질문과 충분히 가깝지 않을 수 있습니다. 답변을 그대로 믿지 말고 출처를 확인해 주세요.',
  CITATION_MISSING: '이 답변에는 출처 표시가 없습니다. 근거를 확인할 수 없는 내용일 수 있습니다.',
  CITATION_INVALID: '답변에서 확인되지 않는 출처 표시를 제거했습니다.',
  NO_VALID_CITATION: '확인된 출처가 없는 답변입니다. 내용을 공식 설명서로 확인해 주세요.',
  UNVERIFIED_URL: '검증되지 않은 링크를 제거했습니다.',
  RESPONSE_TYPE_MISSING: '답변 유형이 표시되지 않았습니다.',
  OUTPUT_TRUNCATED: '답변이 길이 제한으로 중간에 끊겼을 수 있습니다.',
  EVIDENCE_TRUNCATED: '일부 근거가 길이 제한으로 포함되지 않았습니다.',
  SAFETY_EVIDENCE_OMITTED: '안전 관련 근거가 길이 제한으로 모두 포함되지 않아 답변을 생성하지 않았습니다.',
  REQUIRED_CONDITION_UNMET: '안전과 관련된 필수 조건을 답변에서 확인하지 못했습니다.',
  SAFETY_ANSWER_RESTRICTED: '안전을 위해 생성된 답변 대신 매뉴얼 원문 근거를 보여 드립니다.',
  CITATION_MALFORMED: '형식이 올바르지 않은 출처 표시를 제거했습니다.',
  CITATION_LEGACY_FORMAT: '이전 형식의 출처 표시가 있어 정리했습니다. 출처 연결이 정확하지 않을 수 있습니다.',
  PARTIAL_TEXT: '답변이 끝까지 생성되지 않았습니다.',
};

/** 경고를 사용자용 문장으로 바꾼다. 내부 메시지·원문은 노출하지 않는다. */
export function friendlyWarnings(warnings: readonly Pick<GenerationWarning, 'code'>[] | readonly StoredWarning[]): StoredWarning[] {
  const seen = new Set<string>();
  const out: StoredWarning[] = [];
  for (const w of warnings) {
    if (seen.has(w.code)) continue;
    seen.add(w.code);
    const message = CODE_TEXT[w.code];
    if (message) out.push({ code: w.code, message });
  }
  return out;
}

export type Segment = { type: 'text'; text: string } | { type: 'cite'; chunkId: string; index: number };

const MARKER = /\[(?:근거:)?([^[\]\s:]+)\]/g;

/**
 * 완료된 답변 본문을 텍스트·출처 칩으로 나눈다. 유효한 출처(validIds)에 있는 ID만 칩이 되고,
 * 그 외 대괄호는 일반 글자로 둔다. 칩 번호는 validIds 순서.
 */
export function splitCitations(text: string, validIds: readonly string[]): Segment[] {
  const valid = new Map(validIds.map((id, i) => [id, i + 1]));
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKER)) {
    const id = m[1] as string;
    const idx = valid.get(id);
    if (idx === undefined) continue;
    const at = m.index ?? 0;
    if (at > last) out.push({ type: 'text', text: text.slice(last, at) });
    out.push({ type: 'cite', chunkId: id, index: idx });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}

/** 복사용 텍스트: 최종 제공 본문만 쓰고 출처 마커는 번호로 바꾼다. */
export function copyText(message: Pick<ChatMessage, 'content' | 'sources'>): string {
  const ids = (message.sources ?? []).map((s) => s.chunkId);
  return splitCitations(message.content, ids)
    .map((s) => (s.type === 'text' ? s.text : `[${s.index}]`))
    .join('');
}

const fromCitation = (s: GenerationResult['citationSources'][number]): StoredSource => ({ chunkId: s.chunkId, docTitle: s.docTitle, section: s.section, productName: s.productName, sourceUrl: s.sourceUrl });

export interface VisibleAnswer {
  text: string;
  kind: 'generated' | 'restricted';
  sources: StoredSource[];
  warnings: StoredWarning[];
}

const FALLBACK_TEXT: Record<string, string> = {
  api_error: '답변을 만들지 못했습니다. API 연결을 확인한 뒤 다시 시도해 주세요.',
  cancelled: '답변 생성을 중지했습니다.',
  interrupted: '답변 생성이 중단되었습니다.',
  no_results: '이 제품의 매뉴얼에서 질문과 관련된 근거를 찾지 못했습니다.',
  context_overflow: '관련 근거가 너무 많아 한 번에 처리하지 못했습니다. 질문을 더 구체적으로 나눠 주세요.',
  unsupported_product: '이 제품은 아직 답변을 지원하지 않습니다.',
  retrieval_error: '자료를 검색하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  no_product: '먼저 제품을 선택해 주세요.',
  empty_question: '질문을 입력해 주세요.',
  question_too_long: '질문이 너무 깁니다. 줄여서 다시 입력해 주세요.',
};

/**
 * 결과에서 사용자에게 보일 답변을 만든다. 생성 원문(answerText·rawAnswerText)은 읽지 않는다.
 * - restricted: 출처는 안전 근거 문장(excerpts)만. 생성 답변의 인용 출처는 쓰지 않는다.
 * - 보류 정책에서 검증되지 못한 부분 답변은 finalAnswer가 restricted로 만들어 주며, 비어 있으면 안내문을 쓴다.
 */
export function visibleAnswer(result: GenerationResult): VisibleAnswer {
  const fa = result.finalAnswer;
  const fallback = result.userMessage ?? FALLBACK_TEXT[result.state] ?? '답변을 표시할 수 없습니다.';
  const text = fa.text.trim().length > 0 ? fa.text : fallback;
  const warnings = friendlyWarnings(result.warnings);
  if (fa.kind === 'restricted') {
    const sources = fa.excerpts.map((e) => ({ chunkId: e.chunkId, docTitle: e.docTitle, section: e.section, productName: null, sourceUrl: e.sourceUrl, sentence: e.sentence }));
    return { text, kind: 'restricted', sources, warnings };
  }
  const completed = result.state === 'completed';
  // 끝까지 검증되지 않은 부분 답변: 출처 표시는 검증되지 않았으므로 제거한다.
  const shown = completed ? text : text.replace(/\[근거:[^\]\n]*\]/g, '');
  return { text: shown, kind: 'generated', sources: completed ? result.citationSources.map(fromCitation) : [], warnings };
}
