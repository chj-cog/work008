import { describe, expect, it } from 'vitest';
import {
  createDefaultApiSettings,
  isApiConfigured,
  normalizeBaseUrl,
  validateApiSettings,
} from '../src/api/settings';
import { createLocalSettingsStore, type StorageLike } from '../src/storage';

describe('normalizeBaseUrl', () => {
  it.each([
    ['https://host.example', 'https://host.example/v1'],
    ['https://host.example/', 'https://host.example/v1'],
    ['https://host.example/v1', 'https://host.example/v1'],
    ['https://host.example/v1/', 'https://host.example/v1'],
    ['https://host.example/v1/v1', 'https://host.example/v1'],
    ['  host.example/v1  ', 'https://host.example/v1'],
    ['https://host.example/api?x=1#h', 'https://host.example/api/v1'],
    ['http://localhost:8010', 'http://localhost:8010/v1'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeBaseUrl(input)).toBe(expected);
  });

  it.each(['', '   ', 'ftp://host.example', 'javascript:alert(1)', 'http://'])('거부: %j', (input) => {
    expect(normalizeBaseUrl(input)).toBeNull();
  });
});

describe('validateApiSettings', () => {
  it('정상 입력은 정규화된 설정을 돌려준다', () => {
    const r = validateApiSettings({ baseUrl: 'https://h.example/', model: ' m ', apiKey: '' });
    expect(r.ok).toBe(true);
    expect(r.normalized).toEqual({ baseUrl: 'https://h.example/v1', model: 'm', apiKey: '' });
  });

  it('주소·모델명이 비어 있으면 실패하고 normalized는 null', () => {
    const r = validateApiSettings({ baseUrl: '', model: '', apiKey: '' });
    expect(r.ok).toBe(false);
    expect(r.normalized).toBeNull();
    expect(r.issues.filter((i) => i.severity === 'error')).toHaveLength(2);
  });

  it('원격 http 주소는 경고, localhost http는 경고 없음', () => {
    const remote = validateApiSettings({ baseUrl: 'http://h.example', model: 'm', apiKey: '' });
    expect(remote.ok).toBe(true);
    expect(remote.issues.map((i) => i.code)).toContain('INSECURE_URL');
    const local = validateApiSettings({ baseUrl: 'http://localhost:8010', model: 'm', apiKey: '' });
    expect(local.issues).toEqual([]);
  });
});

describe('기본값과 연결 가능 상태', () => {
  it('기본 설정에는 키가 없고 주소가 비어 있어 미설정 상태다', () => {
    const s = createDefaultApiSettings({ defaultBaseUrl: '', defaultModel: 'm' });
    expect(s).toEqual({ baseUrl: '', model: 'm', apiKey: '' });
    expect(isApiConfigured(s)).toBe(false);
    expect(isApiConfigured({ ...s, baseUrl: 'https://h.example/v1' })).toBe(true);
  });
});

describe('설정 저장소', () => {
  const memory = (): StorageLike & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
  };
  const settings = { baseUrl: 'https://h.example/v1', model: 'm', apiKey: 'dummy' };

  it('저장 후 불러오기, 삭제', () => {
    const store = createLocalSettingsStore(memory());
    expect(store.load()).toBeNull();
    expect(store.save(settings)).toBe(true);
    expect(store.load()).toEqual({ ...settings, apiKey: '' });
    store.clear();
    expect(store.load()).toBeNull();
  });

  it('API 키는 저장소에 기록하지 않는다', () => {
    const m = memory();
    createLocalSettingsStore(m).save({ ...settings, apiKey: 'dummy-secret-value' });
    expect(m.getItem('manual-ai.apiSettings')).not.toContain('dummy-secret-value');
    expect(m.getItem('manual-ai.apiSettings')).not.toContain('apiKey');
  });

  it('이전 버전이 저장한 키는 읽을 때 폐기하고 저장소에서 지운다', () => {
    const m = memory();
    m.setItem('manual-ai.apiSettings', JSON.stringify({ baseUrl: 'https://h.example/v1', model: 'm', apiKey: 'legacy-secret' }));
    expect(createLocalSettingsStore(m).load()).toEqual({ baseUrl: 'https://h.example/v1', model: 'm', apiKey: '' });
    expect(m.getItem('manual-ai.apiSettings')).not.toContain('legacy-secret');
  });

  it('손상된 값은 null로 처리한다', () => {
    const m = memory();
    m.setItem('manual-ai.apiSettings', '{not json');
    expect(createLocalSettingsStore(m).load()).toBeNull();
    m.setItem('manual-ai.apiSettings', JSON.stringify({ baseUrl: 1 }));
    expect(createLocalSettingsStore(m).load()).toBeNull();
  });

  it('저장소가 예외를 던져도 앱이 죽지 않는다', () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    const store = createLocalSettingsStore(broken);
    expect(store.load()).toBeNull();
    expect(store.save(settings)).toBe(false);
    expect(() => store.clear()).not.toThrow();
  });
});
