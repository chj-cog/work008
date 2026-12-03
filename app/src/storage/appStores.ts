/**
 * 앱 저장소: 등록 제품, 대화·메시지, 피드백.
 * 저장 레코드는 화이트리스트로 만든다. 생성 원문(answerText/rawAnswerText)과 API 키는 저장 대상 필드가 아니다.
 * 읽을 때 형식이 맞지 않는 레코드는 건너뛰고 개수를 보고한다(손상 데이터가 화면 전체를 막지 않게).
 */
import type { ChatMessage, Conversation, StoredSource, StoredWarning, UserFeedback } from '../types';
import { FEEDBACK_REASONS, MESSAGE_STATUSES, RESPONSE_TYPES } from '../types';
import { StorageError, createMemoryDb, openIndexedDb, type KeyValueDb, type StoreName } from './kv';
import type { ConversationStore } from './index';
import type { FeedbackStore } from '../feedback';
import { createEvaluationStore, type EvaluationStore } from '../evaluation/store';

export interface RegisteredProduct {
  productId: string;
  registeredAt: string;
}

export interface ReadReport {
  skipped: number;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';

function toSource(v: unknown): StoredSource | null {
  if (!isRec(v) || !str(v.chunkId) || !str(v.docTitle) || !str(v.section) || !str(v.sourceUrl)) return null;
  const out: StoredSource = { chunkId: v.chunkId, docTitle: v.docTitle, section: v.section, productName: str(v.productName) ? v.productName : null, sourceUrl: v.sourceUrl };
  if (str(v.sentence)) out.sentence = v.sentence;
  return out;
}

const toWarning = (v: unknown): StoredWarning | null => (isRec(v) && str(v.code) && str(v.message) ? { code: v.code, message: v.message } : null);

/** 메시지를 저장 형식으로 만든다(알려진 필드만 복사). 형식이 맞지 않으면 null. */
export function toStoredMessage(v: unknown): ChatMessage | null {
  if (!isRec(v) || !str(v.id) || !str(v.conversationId) || !str(v.productId) || !str(v.content) || !str(v.createdAt)) return null;
  if (v.role !== 'user' && v.role !== 'assistant') return null;
  const m: ChatMessage = { id: v.id, conversationId: v.conversationId, productId: v.productId, role: v.role, content: v.content, createdAt: v.createdAt };
  if (v.role === 'assistant') {
    if (MESSAGE_STATUSES.includes(v.status as never)) m.status = v.status as ChatMessage['status'];
    if (RESPONSE_TYPES.includes(v.responseType as never)) m.responseType = v.responseType as ChatMessage['responseType'];
    if (Array.isArray(v.retrievedChunkIds)) m.retrievedChunkIds = v.retrievedChunkIds.filter(str);
    if (Array.isArray(v.citedChunkIds)) m.citedChunkIds = v.citedChunkIds.filter(str);
    if (v.answerKind === 'generated' || v.answerKind === 'restricted') m.answerKind = v.answerKind;
    if (Array.isArray(v.sources)) m.sources = v.sources.map(toSource).filter((x): x is StoredSource => x !== null);
    if (Array.isArray(v.warnings)) m.warnings = v.warnings.map(toWarning).filter((x): x is StoredWarning => x !== null);
    if (str(v.answerState)) m.answerState = v.answerState;
    if (str(v.promptVersion)) m.promptVersion = v.promptVersion;
    if (str(v.evidencePolicy)) m.evidencePolicy = v.evidencePolicy;
    if (str(v.citationSpec)) m.citationSpec = v.citationSpec;
  }
  return m;
}

function toConversation(v: unknown): Conversation | null {
  if (!isRec(v) || !str(v.id) || !str(v.productId) || !str(v.createdAt) || !str(v.updatedAt)) return null;
  const c: Conversation = { id: v.id, productId: v.productId, createdAt: v.createdAt, updatedAt: v.updatedAt };
  if (str(v.title)) c.title = v.title;
  return c;
}

function toFeedback(v: unknown): UserFeedback | null {
  if (!isRec(v) || !str(v.id) || !str(v.messageId) || !str(v.createdAt) || (v.rating !== 'up' && v.rating !== 'down')) return null;
  const f: UserFeedback = { id: v.id, messageId: v.messageId, rating: v.rating, createdAt: v.createdAt };
  if (FEEDBACK_REASONS.includes(v.reason as never)) f.reason = v.reason as UserFeedback['reason'];
  if (str(v.comment) && v.comment.length > 0) f.comment = v.comment.slice(0, 1000);
  return f;
}

export interface ProductRegistryStore {
  list(): Promise<RegisteredProduct[]>;
  add(productId: string): Promise<void>;
  remove(productId: string): Promise<void>;
}

export interface AppConversationStore extends ConversationStore {
  deleteConversation(conversationId: string): Promise<void>;
  listAllConversations(): Promise<Conversation[]>;
  /** 마지막 읽기에서 건너뛴 손상 레코드 수 */
  lastReport(): ReadReport;
}

export interface AppStorage {
  readonly persistent: boolean;
  /** 영구 저장소를 열지 못해 메모리로 대체한 이유(있을 때) */
  readonly fallbackReason: string | null;
  products: ProductRegistryStore;
  conversations: AppConversationStore;
  feedback: FeedbackStore & { deleteByMessageId(messageId: string): Promise<void> };
  /** 평가 레코드(messageId 기준). 프로그램 검증·Judge·사람 평가. 생성 원문·키·주소는 저장하지 않는다. */
  evaluations: EvaluationStore;
  /** 모든 사용자 데이터(등록 제품·대화·피드백)를 삭제한다. */
  resetAll(): Promise<void>;
  close(): void;
}

export function createAppStorage(db: KeyValueDb, fallbackReason: string | null = null, now: () => Date = () => new Date()): AppStorage {
  let skipped = 0;
  const read = async <T>(store: StoreName, conv: (v: unknown) => T | null): Promise<T[]> => {
    const out: T[] = [];
    skipped = 0;
    for (const raw of await db.list(store)) {
      const v = conv(raw);
      if (v === null) skipped += 1;
      else out.push(v);
    }
    return out;
  };

  const conversations: AppConversationStore = {
    saveConversation: (c) => db.put('conversations', c.id, toConversation(c) ?? c),
    listConversations: async (productId) => (await read('conversations', toConversation)).filter((c) => c.productId === productId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    listAllConversations: () => read('conversations', toConversation),
    saveMessage: async (m) => {
      const clean = toStoredMessage(m);
      if (!clean) throw new StorageError('unknown', '저장할 수 없는 메시지 형식입니다.');
      await db.put('messages', m.id, clean);
    },
    listMessages: async (conversationId) => (await read('messages', toStoredMessage)).filter((m) => m.conversationId === conversationId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    deleteConversation: async (conversationId) => {
      const msgs = (await read('messages', toStoredMessage)).filter((m) => m.conversationId === conversationId);
      for (const m of msgs) {
        await db.delete('feedback', m.id);
        await db.delete('evaluations', m.id);
        await db.delete('messages', m.id);
      }
      await db.delete('conversations', conversationId);
    },
    lastReport: () => ({ skipped }),
  };

  const products: ProductRegistryStore = {
    list: async () => {
      const rows = await read('products', (v) => (isRec(v) && str(v.productId) && str(v.registeredAt) ? { productId: v.productId, registeredAt: v.registeredAt } : null));
      return rows.sort((a, b) => a.registeredAt.localeCompare(b.registeredAt));
    },
    add: async (productId) => {
      if ((await db.get('products', productId)) !== undefined) return;
      await db.put('products', productId, { productId, registeredAt: now().toISOString() });
    },
    remove: async (productId) => {
      // 제품 삭제 시 그 제품의 대화·메시지·피드백도 함께 지운다(다른 제품과 섞이지 않게).
      const convs = (await read('conversations', toConversation)).filter((c) => c.productId === productId);
      for (const c of convs) await conversations.deleteConversation(c.id);
      await db.delete('products', productId);
    },
  };

  // 피드백은 messageId를 키로 저장해 메시지당 1건이며 수정할 수 있다.
  const feedback: AppStorage['feedback'] = {
    save: async (f) => {
      const clean = toFeedback(f);
      if (!clean) throw new StorageError('unknown', '저장할 수 없는 피드백 형식입니다.');
      await db.put('feedback', f.messageId, clean);
    },
    getByMessageId: async (id) => toFeedback(await db.get('feedback', id)) ?? undefined,
    list: () => read('feedback', toFeedback),
    deleteByMessageId: (id) => db.delete('feedback', id),
  };

  const evaluations = createEvaluationStore(db);
  return { persistent: db.persistent, fallbackReason, products, conversations, feedback, evaluations, resetAll: () => db.clearAll(), close: () => db.close() };
}

/** 영구 저장소(IndexedDB)를 열고, 실패하면 메모리로 대체한다(이유를 함께 알린다). */
export async function openAppStorage(dbName?: string): Promise<AppStorage> {
  try {
    return createAppStorage(await openIndexedDb(globalThis.indexedDB, dbName));
  } catch (e) {
    const reason = e instanceof StorageError ? e.message : '브라우저 저장소를 사용할 수 없습니다.';
    return createAppStorage(createMemoryDb(), `${reason} 이 세션에서만 기록이 유지됩니다.`);
  }
}
