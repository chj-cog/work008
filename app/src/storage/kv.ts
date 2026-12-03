/**
 * 저장소 추상화: 키-값 DB. 운영은 IndexedDB, 테스트·저장소 사용 불가 환경은 메모리.
 * API 키는 어떤 저장소에도 넣지 않는다(저장 레코드는 appStores에서 화이트리스트로 만든다).
 */
export const STORE_NAMES = ['products', 'conversations', 'messages', 'feedback', 'evaluations'] as const;
export type StoreName = (typeof STORE_NAMES)[number];

export type StorageErrorCode = 'unavailable' | 'quota' | 'version' | 'delete_failed' | 'unknown';

export class StorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'StorageError';
  }
}

export interface KeyValueDb {
  readonly persistent: boolean;
  get(store: StoreName, key: string): Promise<unknown | undefined>;
  put(store: StoreName, key: string, value: unknown): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
  list(store: StoreName): Promise<unknown[]>;
  clearAll(): Promise<void>;
  close(): void;
}

export function createMemoryDb(opts: { failPut?: StorageErrorCode; failDelete?: boolean } = {}): KeyValueDb & { raw(store: StoreName): Map<string, unknown> } {
  const data = new Map<StoreName, Map<string, unknown>>(STORE_NAMES.map((n) => [n, new Map()]));
  const st = (n: StoreName) => data.get(n) as Map<string, unknown>;
  return {
    persistent: false,
    raw: st,
    get: async (s, k) => structuredClone(st(s).get(k)),
    put: async (s, k, v) => {
      if (opts.failPut) throw new StorageError(opts.failPut, '저장에 실패했습니다.');
      st(s).set(k, structuredClone(v));
    },
    delete: async (s, k) => {
      if (opts.failDelete) throw new StorageError('delete_failed', '삭제에 실패했습니다.');
      st(s).delete(k);
    },
    list: async (s) => [...st(s).values()].map((v) => structuredClone(v)),
    clearAll: async () => {
      for (const m of data.values()) m.clear();
    },
    close: () => undefined,
  };
}

const DB_NAME = 'manual-ai';
/** 스키마 버전. 올릴 때는 onupgradeneeded에서 마이그레이션을 추가한다. */
export const DB_VERSION = 2; // v2: 'evaluations' 스토어 추가(기존 스토어·데이터는 그대로 유지)

function mapError(e: unknown): StorageError {
  const name = (e as { name?: string } | null)?.name ?? '';
  if (name === 'QuotaExceededError') return new StorageError('quota', '브라우저 저장 공간이 부족합니다.');
  if (name === 'VersionError') return new StorageError('version', '저장소 버전이 이 앱보다 새롭습니다.');
  return new StorageError('unknown', '브라우저 저장소 작업에 실패했습니다.');
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(mapError(r.error));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(mapError(tx.error));
    tx.onabort = () => rej(mapError(tx.error));
  });
}

export async function openIndexedDb(factory: IDBFactory | undefined = globalThis.indexedDB, dbName: string = DB_NAME): Promise<KeyValueDb> {
  if (!factory) throw new StorageError('unavailable', '이 브라우저에서는 저장소를 사용할 수 없습니다.');
  const db = await new Promise<IDBDatabase>((res, rej) => {
    let r: IDBOpenDBRequest;
    try {
      r = factory.open(dbName, DB_VERSION);
    } catch (e) {
      rej(mapError(e));
      return;
    }
    r.onupgradeneeded = () => {
      for (const n of STORE_NAMES) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error?.name === 'VersionError' ? mapError(r.error) : new StorageError('unavailable', '브라우저 저장소를 열 수 없습니다.'));
    r.onblocked = () => rej(new StorageError('unavailable', '다른 탭이 저장소를 사용 중입니다.'));
  });
  return {
    persistent: true,
    get: async (s, k) => req(db.transaction(s, 'readonly').objectStore(s).get(k)),
    put: async (s, k, v) => {
      const tx = db.transaction(s, 'readwrite');
      tx.objectStore(s).put(v, k);
      await txDone(tx);
    },
    delete: async (s, k) => {
      const tx = db.transaction(s, 'readwrite');
      tx.objectStore(s).delete(k);
      try {
        await txDone(tx);
      } catch {
        throw new StorageError('delete_failed', '삭제에 실패했습니다.');
      }
    },
    list: async (s) => req(db.transaction(s, 'readonly').objectStore(s).getAll()),
    clearAll: async () => {
      const tx = db.transaction([...STORE_NAMES], 'readwrite');
      for (const n of STORE_NAMES) tx.objectStore(n).clear();
      await txDone(tx);
    },
    close: () => db.close(),
  };
}
