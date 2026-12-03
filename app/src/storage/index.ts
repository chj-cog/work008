/** 데이터 저장 모듈. 대화 저장(IndexedDB)은 A-9에서 구현하며 지금은 인터페이스만 둔다. */
import type { ChatMessage, Conversation } from '../types';

export interface ConversationStore {
  saveConversation(conversation: Conversation): Promise<void>;
  listConversations(productId: string): Promise<Conversation[]>;
  saveMessage(message: ChatMessage): Promise<void>;
  listMessages(conversationId: string): Promise<ChatMessage[]>;
}

export { createLocalSettingsStore, type SettingsStore, type StorageLike } from './settingsStore';
export { createAppStorage, openAppStorage, toStoredMessage, type AppStorage, type AppConversationStore, type ProductRegistryStore, type RegisteredProduct } from './appStores';
export { createMemoryDb, openIndexedDb, StorageError, STORE_NAMES, type KeyValueDb, type StorageErrorCode } from './kv';
