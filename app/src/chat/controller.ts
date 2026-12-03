/**
 * 채팅 컨트롤러 (A-9): RagService.ask를 감싸 대화 상태·저장·취소·안전 표시 계약을 지킨다. UI 프레임워크에 의존하지 않는다.
 * RAG·임베딩·API·필수 조건 검증 로직은 여기서 다시 구현하지 않고 ask 결과를 그대로 사용한다.
 */
import { buildEvaluationRecord, type DataOrigin } from '../evaluation';
import type { AskHandlers, AskRequest, GenerationResult, GenerationStage, StreamPolicy } from '../generation';
import type { AppStorage } from '../storage';
import type { ChatMessage, Conversation, UserFeedback } from '../types';
import { friendlyWarnings, streamingDisplay, visibleAnswer } from './safeDisplay';

export type AskFn = (request: AskRequest, handlers: AskHandlers) => Promise<GenerationResult>;

export interface ChatRuntimeInfo {
  promptVersion: string;
  evidencePolicy: string;
  citationSpec: string;
}

export interface PendingTurn {
  conversationId: string;
  question: string;
  messageId: string;
  stage: GenerationStage | 'starting';
  /** 생성 전에 알려 주는 전달 방식. null이면 아직 모름(보류로 취급해 글을 보이지 않는다) */
  policy: StreamPolicy | null;
  /** 화면에 보일 스트리밍 텍스트. 보류 정책에서는 항상 빈 문자열 */
  streamText: string;
}

export interface ChatState {
  productId: string | null;
  conversationId: string | null;
  conversations: Conversation[];
  messages: ChatMessage[];
  feedback: Record<string, UserFeedback>;
  pending: PendingTurn | null;
  /** 저장소 오류 안내(대화는 계속할 수 있다) */
  storageNotice: string | null;
}

export type SendOutcome = 'started' | 'busy' | 'empty' | 'no_product';

export interface ChatControllerDeps {
  storage: AppStorage;
  ask: AskFn;
  runtime: ChatRuntimeInfo;
  newId?: () => string;
  now?: () => Date;
  /** 평가 레코드(프로그램 검증)의 데이터 구분. 기본 operational. 개발 하니스는 fixture */
  dataOrigin?: DataOrigin;
}

let counter = 0;
function defaultId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  counter += 1;
  return `id-${Date.now().toString(36)}-${counter}`;
}

const TITLE_MAX = 40;

export class ChatController {
  private state: ChatState = { productId: null, conversationId: null, conversations: [], messages: [], feedback: {}, pending: null, storageNotice: null };
  private readonly listeners = new Set<() => void>();
  /** 세대 번호: 취소·제품 변경·대화 전환마다 올려 이전 요청의 늦은 콜백이 화면을 바꾸지 못하게 한다. */
  private gen = 0;
  private abort: AbortController | null = null;
  private askFn: AskFn;
  private readonly newId: () => string;
  private readonly now: () => Date;

  constructor(private readonly deps: ChatControllerDeps) {
    this.askFn = deps.ask;
    this.newId = deps.newId ?? defaultId;
    this.now = deps.now ?? (() => new Date());
  }

  /** 설정(주소·모델·키)이 바뀌면 새 ask로 교체한다. 진행 중인 요청에는 영향이 없다. */
  setAsk(ask: AskFn): void {
    this.askFn = ask;
  }

  getState = (): ChatState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private set(patch: Partial<ChatState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  private notice(e: unknown): string {
    const code = (e as { code?: string } | null)?.code;
    if (code === 'quota') return '브라우저 저장 공간이 부족해 이 대화를 저장하지 못했습니다. 오래된 대화를 삭제해 주세요.';
    if (code === 'delete_failed') return '삭제하지 못했습니다. 다시 시도해 주세요.';
    return '대화를 저장하지 못했습니다. 이 세션에서는 계속 사용할 수 있지만 새로고침하면 사라질 수 있습니다.';
  }

  /** 진행 중인 요청을 취소하고 이후의 콜백을 무시한다. */
  private invalidate(): void {
    this.gen += 1;
    this.abort?.abort();
    this.abort = null;
  }

  async selectProduct(productId: string | null): Promise<void> {
    this.invalidate();
    const token = this.gen;
    this.set({ productId, conversationId: null, conversations: [], messages: [], feedback: {}, pending: null, storageNotice: null });
    if (productId === null) return;
    try {
      const list = await this.deps.storage.conversations.listConversations(productId);
      if (token !== this.gen) return;
      this.set({ conversations: list });
      const first = list[0];
      if (first) await this.openConversation(first.id);
    } catch (e) {
      if (token === this.gen) this.set({ storageNotice: this.notice(e) });
    }
  }

  newConversation(): void {
    this.invalidate();
    this.set({ conversationId: null, messages: [], feedback: {}, pending: null });
  }

  async openConversation(conversationId: string): Promise<void> {
    this.invalidate();
    const token = this.gen;
    this.set({ pending: null });
    try {
      const messages = await this.deps.storage.conversations.listMessages(conversationId);
      const feedback: Record<string, UserFeedback> = {};
      for (const m of messages) {
        if (m.role !== 'assistant') continue;
        const f = await this.deps.storage.feedback.getByMessageId(m.id);
        if (f) feedback[m.id] = f;
      }
      if (token !== this.gen) return;
      const skipped = this.deps.storage.conversations.lastReport().skipped;
      this.set({ conversationId, messages, feedback, storageNotice: skipped > 0 ? `손상된 저장 기록 ${skipped}건은 건너뛰었습니다.` : null });
    } catch (e) {
      if (token === this.gen) this.set({ storageNotice: this.notice(e) });
    }
  }

  async deleteConversation(conversationId: string): Promise<void> {
    if (this.state.conversationId === conversationId) this.newConversation();
    try {
      await this.deps.storage.conversations.deleteConversation(conversationId);
      const productId = this.state.productId;
      if (productId) this.set({ conversations: await this.deps.storage.conversations.listConversations(productId), storageNotice: null });
    } catch (e) {
      this.set({ storageNotice: this.notice(e) });
    }
  }

  /** 답변 생성 중지. 받은 내용은 부분 답변으로 남고(보류 정책이면 표시되지 않음) 검증되지 않은 상태로 기록된다. */
  cancel(): void {
    this.abort?.abort();
  }

  /** 화면을 떠날 때: 진행 중 요청을 취소하고 늦은 콜백을 무시한다(구독은 유지해 StrictMode 재마운트에 안전). */
  dispose(): void {
    this.invalidate();
    if (this.state.pending) this.set({ pending: null });
  }

  async send(rawQuestion: string): Promise<SendOutcome> {
    if (this.state.pending) return 'busy'; // 중복 전송 방지
    const question = rawQuestion.trim();
    if (question.length === 0) return 'empty';
    const productId = this.state.productId;
    if (productId === null) return 'no_product';

    const { storage, runtime } = this.deps;
    const history = this.state.messages.map((m) => ({ role: m.role, content: m.content, complete: m.role === 'user' ? undefined : m.status === 'complete' && m.answerKind === 'generated' }));
    const createdAt = this.now().toISOString();
    let conversationId = this.state.conversationId;
    let conversation: Conversation | null = null;
    if (conversationId === null) {
      conversationId = this.newId();
      conversation = { id: conversationId, productId, createdAt, updatedAt: createdAt, title: question.slice(0, TITLE_MAX) };
    }
    const convId = conversationId;
    const userMessage: ChatMessage = { id: this.newId(), conversationId: convId, productId, role: 'user', content: question, createdAt };
    const assistantId = this.newId();

    this.gen += 1;
    const token = this.gen;
    const controller = new AbortController();
    this.abort = controller;
    this.set({
      conversationId: convId,
      messages: [...this.state.messages, userMessage],
      pending: { conversationId: convId, question, messageId: assistantId, stage: 'starting', policy: null, streamText: '' },
      storageNotice: null,
    });

    let notice: string | null = null;
    try {
      if (conversation) await storage.conversations.saveConversation(conversation);
      await storage.conversations.saveMessage(userMessage);
    } catch (e) {
      notice = this.notice(e);
    }
    if (token !== this.gen) return 'started';
    if (notice) this.set({ storageNotice: notice });

    const live = () => token === this.gen && this.state.pending?.messageId === assistantId;
    const patchPending = (p: Partial<PendingTurn>) => {
      if (live() && this.state.pending) this.set({ pending: { ...this.state.pending, ...p } });
    };

    let result: GenerationResult | null;
    try {
      result = await this.askFn(
        { productId, question, history, signal: controller.signal, messageId: assistantId },
        {
          onStage: (stage) => patchPending({ stage }),
          onStreamPolicy: (policy) => patchPending({ policy }),
          onText: (_delta, full) => {
            // 보류 정책(또는 정책 미확정)에서는 생성 중인 글을 절대 보이지 않는다.
            const policy = this.state.pending?.policy ?? null;
            patchPending({ streamText: streamingDisplay(policy, full) });
          },
          onFinalAnswer: () => undefined, // 최종 표시는 ask 결과 하나로만 한다(이중 표시 방지)
        },
      );
    } catch {
      result = null;
    }

    const assistant = this.toAssistantMessage(result, { conversationId: convId, productId, assistantId, runtime });
    const stillCurrent = live();
    if (this.abort === controller) this.abort = null;

    // 화면 상태는 최신 요청일 때만 바꾸고, 저장은 요청이 속한 대화에 항상 한다(전환·취소 후에도 기록이 섞이지 않는다).
    if (stillCurrent) this.set({ messages: [...this.state.messages, assistant], pending: null });
    try {
      await storage.conversations.saveMessage(assistant);
      await this.recordEvaluation(result, assistant);
      const updated: Conversation = { id: convId, productId, createdAt: conversation?.createdAt ?? createdAt, updatedAt: this.now().toISOString(), title: conversation?.title ?? this.state.conversations.find((c) => c.id === convId)?.title ?? question.slice(0, TITLE_MAX) };
      await storage.conversations.saveConversation(updated);
      if (this.state.productId === productId) this.set({ conversations: await storage.conversations.listConversations(productId) });
    } catch (e) {
      if (token === this.gen || this.state.conversationId === convId) this.set({ storageNotice: this.notice(e) });
    }
    return 'started';
  }

  /** 결과를 저장·표시용 assistant 메시지로 만든다. 생성 원문은 사용하지 않는다(safeDisplay.visibleAnswer). */
  private toAssistantMessage(result: GenerationResult | null, c: { conversationId: string; productId: string; assistantId: string; runtime: ChatRuntimeInfo }): ChatMessage {
    const createdAt = this.now().toISOString();
    const base = { id: c.assistantId, conversationId: c.conversationId, productId: c.productId, role: 'assistant' as const, createdAt, promptVersion: c.runtime.promptVersion, evidencePolicy: c.runtime.evidencePolicy, citationSpec: c.runtime.citationSpec };
    if (result === null) {
      return { ...base, content: '예기치 않은 오류로 답변을 만들지 못했습니다. 다시 시도해 주세요.', status: 'error', answerState: 'api_error', answerKind: 'generated', sources: [], warnings: [] };
    }
    const v = visibleAnswer(result);
    const restricted = v.kind === 'restricted';
    return {
      ...base,
      content: v.text,
      status: result.messageStatus,
      // 제한 답변에는 모델이 표시한 응답 유형을 붙이지 않는다(생성 답변이 제공되지 않았다).
      ...(result.responseType && !restricted ? { responseType: result.responseType } : {}),
      retrievedChunkIds: result.usedEvidenceIds,
      citedChunkIds: restricted ? [] : v.sources.map((s) => s.chunkId),
      answerKind: v.kind,
      sources: v.sources,
      warnings: friendlyWarnings(v.warnings),
      answerState: result.state,
    };
  }

  /** 프로그램 검증 평가 레코드를 저장한다(원문 없음). 실패해도 대화에는 영향이 없다. 완료되지 않은 답변도 기록하되 미평가 항목은 비워 둔다. */
  private async recordEvaluation(result: GenerationResult | null, assistant: ChatMessage): Promise<void> {
    if (result === null) return;
    try {
      await this.deps.storage.evaluations.create(buildEvaluationRecord(result, { id: this.newId(), origin: this.deps.dataOrigin ?? 'operational', evaluatedAt: this.now().toISOString() }, { citationSpec: assistant.citationSpec ?? null, evidencePolicy: assistant.evidencePolicy ?? null }));
    } catch {
      // 평가 기록 실패는 사용자 흐름을 막지 않는다.
    }
  }

  async saveFeedback(messageId: string, rating: 'up' | 'down', extra: { reason?: UserFeedback['reason']; comment?: string } = {}): Promise<void> {
    const { reason, comment } = extra;
    const message = this.state.messages.find((m) => m.id === messageId && m.role === 'assistant');
    // 취소·오류 답변은 평가 대상이 아니다(docs/ui.md).
    if (!message || message.status !== 'complete') return;
    const existing = this.state.feedback[messageId];
    const fb: UserFeedback = { id: existing?.id ?? this.newId(), messageId, rating, createdAt: existing?.createdAt ?? this.now().toISOString(), ...(reason ? { reason } : {}), ...(comment && comment.trim() ? { comment: comment.trim().slice(0, 1000) } : {}) };
    this.set({ feedback: { ...this.state.feedback, [messageId]: fb } });
    try {
      await this.deps.storage.feedback.save(fb);
    } catch (e) {
      this.set({ storageNotice: this.notice(e) });
    }
  }
}
