import type { ApiError } from './errors';

/**
 * LLM 호출의 유일한 접점 (docs/api.md §7). 구현: openaiClient.ts (OpenAI 호환, vLLM 기본).
 */
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRequestOptions {
  temperature?: number;
  maxTokens?: number;
  /** 생성 취소 (AbortController) */
  signal?: AbortSignal;
  /** 이 호출만의 무활동 타임아웃(ms). 없으면 설정값 */
  timeoutMs?: number;
  /** 이 호출만의 서버별 추가 요청 필드 */
  extraBody?: Record<string, unknown>;
}

/** 서버가 알려 준 값만 담는다. 알 수 없으면 null — 추정하지 않는다. */
export interface TokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface ApiMetrics {
  /** 요청 시작 → 종료(성공·실패·취소 모두) */
  totalMs: number;
  /** 요청 시작 → 첫 본문(content) 조각. 스트리밍 외 또는 미수신이면 null */
  firstTokenMs: number | null;
  /** HTTP 상태 (응답 전 실패면 null) */
  status: number | null;
  /** 응답이 알려 준 모델 ID (없으면 null) */
  model: string | null;
  /** stop / length 등 서버가 보고한 종료 사유 (없으면 null=미확인) */
  finishReason: string | null;
  usage: TokenUsage | null;
}

export interface CompletionResult {
  /** message.content (없으면 빈 문자열) */
  text: string;
  /** reasoning/reasoning_content (답변과 분리). 없으면 빈 문자열 */
  reasoning: string;
  metrics: ApiMetrics;
}

export interface JsonResult {
  value: unknown;
  rawText: string;
  metrics: ApiMetrics;
}

export interface StreamResult {
  /** 지금까지 받은 답변 텍스트 (오류·취소 시에도 보존) */
  text: string;
  reasoning: string;
  /** [DONE] 또는 finish_reason까지 정상 수신 */
  completed: boolean;
  /** [DONE] 수신 여부 */
  doneSeen: boolean;
  error: ApiError | null;
  /** 사용자가 취소했는지. 서버 쪽 생성 중단은 확인되지 않는다. */
  cancelledByClient: boolean;
  metrics: ApiMetrics;
}

export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'end'; result: StreamResult };

export interface ConnectionCheck {
  ok: boolean;
  models: string[];
  /** 선택한 모델이 목록에 있는지 (목록을 못 받았으면 null) */
  modelFound: boolean | null;
  error: ApiError | null;
  metrics: ApiMetrics;
}

export interface ChatClient {
  /** GET /models — 모델 ID 목록 */
  listModels(signal?: AbortSignal): Promise<string[]>;
  /** 연결 확인: /models 조회 + 선택 모델 존재 여부. 실패해도 throw하지 않고 error에 담는다. */
  checkConnection(signal?: AbortSignal): Promise<ConnectionCheck>;
  /** POST /chat/completions (stream: false) */
  complete(messages: LlmMessage[], options?: LlmRequestOptions): Promise<CompletionResult>;
  /** POST /chat/completions (stream: true) — 텍스트 조각을 순서대로 반환, 실패 시 throw */
  streamChat(messages: LlmMessage[], options?: LlmRequestOptions): AsyncIterable<string>;
  /** 스트리밍 이벤트(text/reasoning/end). 오류·취소는 end 이벤트의 result.error로 전달되며 throw하지 않는다. */
  streamEvents(messages: LlmMessage[], options?: LlmRequestOptions): AsyncGenerator<StreamEvent, void, undefined>;
  /** 스트리밍을 끝까지 소비해 결과를 모은다. onText로 조각을 받을 수 있다. throw하지 않는다. */
  streamChatResult(messages: LlmMessage[], options?: LlmRequestOptions, onText?: (chunk: string) => void): Promise<StreamResult>;
  /** JSON 응답 (stream:false, response_format:json_object, judge temperature). 파싱된 값만 반환 */
  completeJson(messages: LlmMessage[], options?: LlmRequestOptions): Promise<unknown>;
  completeJsonResult(messages: LlmMessage[], options?: LlmRequestOptions): Promise<JsonResult>;
}
