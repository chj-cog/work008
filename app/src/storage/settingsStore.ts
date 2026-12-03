import { isRecord } from '../data/validators/primitives';
import type { ApiSettings } from '../types';

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface SettingsStore {
  /** 저장된 설정, 없거나 손상되었으면 null */
  load(): ApiSettings | null;
  /** 저장 성공 여부 (저장소가 막혀 있으면 false) */
  save(settings: ApiSettings): boolean;
  clear(): void;
}

export const SETTINGS_STORAGE_KEY = 'manual-ai.apiSettings';

/**
 * API 설정을 브라우저 로컬 저장소에 보관한다. **API 키는 저장하지 않는다**(메모리에서만 유지, docs/api.md §2).
 * 저장 대상은 주소·모델명뿐이며, 이전 버전이 저장한 apiKey 필드가 있으면 읽을 때 폐기하고 저장소에서 지운다.
 * 저장소 접근 오류는 모두 흡수한다.
 */
export function createLocalSettingsStore(storage: StorageLike, key: string = SETTINGS_STORAGE_KEY): SettingsStore {
  return {
    load() {
      try {
        const raw = storage.getItem(key);
        if (raw === null) return null;
        const parsed: unknown = JSON.parse(raw);
        if (isRecord(parsed) && typeof parsed.baseUrl === 'string' && typeof parsed.model === 'string') {
          if ('apiKey' in parsed) {
            // 이전 버전이 남긴 키 제거(마이그레이션)
            try {
              storage.setItem(key, JSON.stringify({ baseUrl: parsed.baseUrl, model: parsed.model }));
            } catch {
              /* 무시 */
            }
          }
          return { baseUrl: parsed.baseUrl, model: parsed.model, apiKey: '' };
        }
        return null;
      } catch {
        return null;
      }
    },
    save(settings) {
      try {
        storage.setItem(key, JSON.stringify({ baseUrl: settings.baseUrl, model: settings.model }));
        return true;
      } catch {
        return false;
      }
    },
    clear() {
      try {
        storage.removeItem(key);
      } catch {
        /* 저장소 접근 불가 시 무시 */
      }
    },
  };
}
