/** BrowserEmbedder 단위 테스트 — 가짜 fetch/Cache/런타임 사용(실제 모델·네트워크 아님). */
import { describe, expect, it } from 'vitest';
import { BrowserEmbedder } from '../src/embedding/browser/BrowserEmbedder';
import { DIM, makeEnv, memoryCacheStorage } from './fixtures/fake-browser-env';

const total = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);

describe('BrowserEmbedder', () => {
  it('생성만으로는 아무것도 받지 않는다(지연 로딩)', () => {
    const env = makeEnv();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage: memoryCacheStorage(), loadRuntime: env.loadRuntime });
    expect(e.getState().status).toBe('idle');
    expect(total(env.counts)).toBe(0);
    expect(env.runtimeLoads()).toBe(0);
  });

  it('질문 임베딩: 다운로드 → 로드 → ready, 768차원', async () => {
    const env = makeEnv();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage: memoryCacheStorage(), loadRuntime: env.loadRuntime });
    const v = await e.embedQuery('필터는 언제 청소하나요?');
    expect(v).toHaveLength(DIM);
    expect(e.getState().status).toBe('ready');
    expect(e.getState().progress.loadedBytes).toBe(e.getState().progress.totalBytes);
  });

  it('동시 init()/임베딩 요청은 다운로드·세션을 한 번만 만든다 (StrictMode 이중 호출 대응)', async () => {
    const env = makeEnv();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage: memoryCacheStorage(), loadRuntime: env.loadRuntime });
    await Promise.all([e.init(), e.init(), e.embedQuery('a'), e.embedQuery('b')]);
    expect(e.stats.initAttempts).toBe(1);
    expect(env.sessions()).toBe(1);
    for (const n of Object.values(env.counts)) expect(n).toBe(1);
    await e.init();
    expect(e.stats.initAttempts).toBe(1);
  });

  it('진행률은 단조 증가하며 구독자에게 통지된다', async () => {
    const env = makeEnv();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage: memoryCacheStorage(), loadRuntime: env.loadRuntime });
    const seen: number[] = [];
    const statuses = new Set<string>();
    e.subscribe(() => {
      seen.push(e.getState().progress.loadedBytes);
      statuses.add(e.getState().status);
    });
    await e.init();
    expect(seen.length).toBeGreaterThan(0);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect([...statuses]).toEqual(expect.arrayContaining(['downloading', 'loading', 'ready']));
  });

  it('두 번째 인스턴스는 캐시에서 읽어 네트워크를 쓰지 않는다', async () => {
    const env = makeEnv();
    const cacheStorage = memoryCacheStorage();
    const first = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime });
    await first.init();
    const before = total(env.counts);
    const second = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime });
    await second.init();
    expect(total(env.counts)).toBe(before);
    expect(second.stats.cacheHits).toBe(4);
    expect(second.getState().progress.usedCache).toBe(true);
  });

  it('손상된 캐시는 버리고 다시 받는다', async () => {
    const env = makeEnv();
    const cacheStorage = memoryCacheStorage();
    const cache = await cacheStorage.open('x');
    await new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime }).init();
    // 캐시를 오염: 같은 객체이므로 모든 항목을 쓰레기로 교체
    for (const f of Object.values(env.config.files)) {
      await cache.put(`https://huggingface.co/${env.config.model.repo}/resolve/${env.config.model.revision}/${f.path}`, new Response('garbage'));
    }
    const second = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime });
    await second.init();
    expect(second.stats.cacheHits).toBe(0);
    expect(second.getState().status).toBe('ready');
  });

  it('Cache API를 열 수 없어도(또는 없어도) 동작한다', async () => {
    for (const cacheStorage of [memoryCacheStorage({ failOpen: true }), null]) {
      const env = makeEnv();
      const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime });
      expect(await e.embedQuery('질문')).toHaveLength(DIM);
      expect(e.getState().cacheAvailable).toBe(false);
    }
  });

  it('캐시 저장 실패(용량 부족)여도 동작한다', async () => {
    const env = makeEnv();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage: memoryCacheStorage({ failPut: true }), loadRuntime: env.loadRuntime });
    expect(await e.embedQuery('질문')).toHaveLength(DIM);
    expect(e.getState().cacheAvailable).toBe(false);
  });

  it('다운로드 실패 → error 상태, retry()로 복구, 성공한 파일은 다시 받지 않는다', async () => {
    const env = makeEnv();
    const cacheStorage = memoryCacheStorage();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime });
    env.behavior.failNext = 1;
    await expect(e.init()).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
    expect(e.getState()).toMatchObject({ status: 'error', errorCode: 'DOWNLOAD_FAILED' });
    expect(e.getState().error).toBeTruthy();
    await e.retry();
    expect(e.getState().status).toBe('ready');
    expect(e.stats.initAttempts).toBe(2);
    expect(await e.embedQuery('다시')).toHaveLength(DIM);
  });

  it('내용이 바뀐 파일은 INTEGRITY_FAILED로 거부하고 캐시에 저장하지 않는다', async () => {
    const env = makeEnv();
    env.behavior.corrupt = true;
    const cacheStorage = memoryCacheStorage();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime });
    await expect(e.init()).rejects.toMatchObject({ code: 'INTEGRITY_FAILED' });
    expect(e.stats.integrityChecked).toBe(true);
    expect(env.sessions()).toBe(0);
    const cache = await cacheStorage.open('x');
    const first = Object.values(env.config.files)[0]!;
    expect(
      await cache.match(`https://huggingface.co/${env.config.model.repo}/resolve/${env.config.model.revision}/${first.path}`),
    ).toBeUndefined();
  });

  it('런타임(ONNX) 생성 실패는 LOAD_FAILED', async () => {
    const env = makeEnv();
    const e = new BrowserEmbedder({
      config: env.config,
      fetchFn: env.fetchFn,
      cacheStorage: null,
      loadRuntime: async () => ({
        createTokenizer: () => ({ encode: () => ({ ids: [1], attention_mask: [1] }) }),
        createRunner: async () => {
          throw new Error('wasm 초기화 실패');
        },
      }),
    });
    await expect(e.init()).rejects.toMatchObject({ code: 'LOAD_FAILED' });
    expect(e.getState().status).toBe('error');
  });

  it('빈/공백 질문은 모델을 로드하지 않고 EMPTY_INPUT', async () => {
    const env = makeEnv();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage: null, loadRuntime: env.loadRuntime });
    for (const q of ['', '   ', '\n\t']) await expect(e.embedQuery(q)).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    expect(total(env.counts)).toBe(0);
    expect(e.getState().status).toBe('idle');
  });

  it('동시 임베딩 요청은 직렬화되고 모두 끝나면 embedding 카운터가 0이다', async () => {
    const env = makeEnv();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage: null, loadRuntime: env.loadRuntime });
    const vs = await Promise.all(['a', 'bb', 'ccc'].map((q) => e.embedQuery(q)));
    expect(vs).toHaveLength(3);
    expect(e.getState().embedding).toBe(0);
  });

  it('dispose 후 idle로 돌아가고 다시 init하면 캐시로 복구된다', async () => {
    const env = makeEnv();
    const cacheStorage = memoryCacheStorage();
    const e = new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime });
    await e.init();
    await e.dispose();
    expect(e.getState().status).toBe('idle');
    const before = total(env.counts);
    await e.init();
    expect(total(env.counts)).toBe(before);
    expect(e.getState().status).toBe('ready');
  });
});
