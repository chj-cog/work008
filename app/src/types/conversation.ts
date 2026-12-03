/** 대화 타입 (저장 방식은 storage 모듈, 기능은 A-8/A-9에서 구현). */

export const RESPONSE_TYPES = ['answered', 'partial', 'no_evidence', 'safety_refusal'] as const;
export type ResponseType = (typeof RESPONSE_TYPES)[number];

export const MESSAGE_STATUSES = ['complete', 'cancelled', 'incomplete', 'error'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export interface Conversation {
  id: string;
  productId: string;
  createdAt: string;
  updatedAt: string;
  /** 목록에 보일 제목: 첫 사용자 질문 일부(사용자가 입력한 글이며 생성 답변이 아니다) */
  title?: string;
}

/** 저장되는 출처(근거) 정보. 검증된 인용 또는 제한 답변의 안전 근거 문장만 담는다. */
export interface StoredSource {
  chunkId: string;
  docTitle: string;
  section: string;
  productName: string | null;
  sourceUrl: string;
  /** 제한 답변의 근거 원문 문장(있을 때만) */
  sentence?: string;
}

export interface StoredWarning {
  code: string;
  message: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  productId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  /** assistant 메시지만 */
  status?: MessageStatus;
  responseType?: ResponseType;
  /** 검색 후보 청크 ID (평가·피드백 연결용) */
  retrievedChunkIds?: string[];
  /** 답변에 인용된, 코드 검증을 통과한 청크 ID */
  citedChunkIds?: string[];
  /** assistant: 사용자에게 제공된 답변의 종류. restricted이면 content는 안내문이며 생성 답변이 아니다. */
  answerKind?: 'generated' | 'restricted';
  /** assistant: 화면에 보이는 출처(코드 검증 통과분만) */
  sources?: StoredSource[];
  warnings?: StoredWarning[];
  /** assistant: AnswerState 문자열(completed, api_error, …) */
  answerState?: string;
  promptVersion?: string;
  evidencePolicy?: string;
  citationSpec?: string;
}
