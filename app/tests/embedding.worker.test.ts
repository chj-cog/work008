/**
 * WorkerEmbedder + worker host 단위 테스트. 가짜 Worker(메시지는 structuredClone으로 직렬화 검증)가
 * 실제 BrowserEmbedder(가짜 fetch/Cache/런타임)를 구동한다. 실제 브라우저 Worker 검증은 dev/embedding-check.html.
 */
import { describe, expect, it } from 'vitest';
import { BrowserEmbedder } from '../src/embedding/browser/BrowserEmbedder';
import { createWorkerHost } from '../src/embedding/worker/host';
import type { WorkerRequest, WorkerResponse } from '../src/embedding/worker/protocol';
import { WorkerEmbedder, type WorkerLike } from '../src/embedding/worker/WorkerEmbedder';
import { DIM, makeEnv, memoryCacheStorage } from './fixtures/fake-browser-env';

type FakeWorker = WorkerLike & { embedder: BrowserEmbedder; terminated: boolean; crash(): void };

function setup() {
  const env = makeEnv();
  const cacheStorage = memoryCacheStorage();
  const workers: FakeWorker[] = [];
  const createEmbedder = () => new BrowserEmbedder({ config: env.config, fetchFn: env.fetchFn, cacheStorage, loadRuntime: env.loadRuntime });
  const create = (): WorkerLike => {
    const embedder = createEmbedder();
    const w = {
      embedder,
      terminated: false,
      onmessage: null,
      onerror: null,
      postMessage(req: WorkerRequest) {
        if (w.terminated) return;
        const copy = structuredClone(req);
        queueMicrotask(() => void host.handle(copy));
      },
      terminate() {
        w.terminated = true;
      },
      crash() {
        w.onerror?.(new Error('worker crashed'));
      },
    } as unknown as FakeWorker;
    const host = createWorkerHost(embedder, (m: WorkerResponse) => {
      const copy = structuredClone(m);
      queueMicrotask(() => {
        if (!w.terminated) w.onmessage?.({ data: copy });
      });
    });
    workers.push(w);
    return w;
  };
  const client = new WorkerEmbedder(create, Object.values(env.config.files).reduce((s, f) => s + f.bytes, 0));
  return { env, client, workers, createEmbedder };
}

describe('WorkerEmbedder', () => {
  it('생성만으로는 Worker도 모델도 만들지 않는다', () => {
    const { client, workers, env } = setup();
    expect(workers).toHaveLength(0);
    expect(client.getState().status).toBe('idle');
    expect(Object.keys(env.counts)).toHaveLength(0);
  });

  it('질문 임베딩이 Worker에서 수행되어 768차원 벡터를 돌려준다', async () => {
    const { client } = setup();
    const v = await client.embedQuery('필터 청소');
    expect(v).toHaveLength(DIM);
    expect(client.getState().status).toBe('ready');
  });

  it('Worker 결과가 메인 스레드 BrowserEmbedder 결과와 같다(동일 입력)', async () => {
    const { client, createEmbedder } = setup();
    const direct = createEmbedder();
    for (const text of ['a', '필터 청소', 'ZZ-9Q4 표시']) {
      expect(await client.embedQuery(text)).toEqual(await direct.embedQuery(text));
    }
    const doc = { text: '문서 본문', title: '제목' };
    expect(await client.embedDocument(doc)).toEqual(await direct.embedDocument(doc));
  });

  it('동시 init/임베딩 요청은 Worker·다운로드·세션을 한 번만 만든다', async () => {
    const { client, workers, env } = setup();
    await Promise.all([client.init(), client.init(), client.embedQuery('a'), client.embedQuery('bb')]);
    expect(client.workersCreated).toBe(1);
    expect(workers).toHaveLength(1);
    const stats = await client.stats();
    expect(stats).toMatchObject({ initAttempts: 1, sessionCreations: 1 });
    for (const n of Object.values(env.counts)) expect(n).toBe(1);
    await client.init();
    expect((await client.stats())?.initAttempts).toBe(1);
  });

  it('요청 id로 동시 요청의 응답을 구분한다', async () => {
    const { client, createEmbedder } = setup();
    const direct = createEmbedder();
    const texts = ['a', 'bb', 'ccc', 'dddd'];
    const results = await Promise.all(texts.map((t) => client.embedQuery(t)));
    for (const [i, t] of texts.entries()) expect(results[i]).toEqual(await direct.embedQuery(t));
    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(texts.length);
  });

  it('다운로드 진행률·상태가 메인 스레드로 전달된다', async () => {
    const { client } = setup();
    const statuses = new Set<string>();
    const loaded: number[] = [];
    client.subscribe(() => {
      const s = client.getState();
      statuses.add(s.status);
      loaded.push(s.progress.loadedBytes);
    });
    await client.init();
    expect([...statuses]).toEqual(expect.arrayContaining(['downloading', 'loading', 'ready']));
    expect([...loaded].sort((a, b) => a - b)).toEqual(loaded);
    expect(client.getState().progress.loadedBytes).toBe(client.getState().progress.totalBytes);
  });

  it('Worker 안의 오류(다운로드 실패)가 코드와 함께 전달되고 같은 Worker에서 재시도할 수 있다', async () => {
    const { client, env } = setup();
    env.behavior.failNext = 1;
    await expect(client.init()).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
    expect(client.getState()).toMatchObject({ status: 'error', errorCode: 'DOWNLOAD_FAILED' });
    await client.retry();
    expect(client.getState().status).toBe('ready');
    expect(client.workersCreated).toBe(1);
    expect(await client.embedQuery('다시')).toHaveLength(DIM);
  });

  it('Worker가 죽으면 대기 중 요청이 WORKER_FAILED로 실패하고, 재시도 시 새 Worker가 만들어진다', async () => {
    const { client, workers } = setup();
    await client.init();
    const inflight = client.embedQuery('진행 중');
    // 요청이 Worker로 전달된 직후 Worker가 죽는다
    await Promise.resolve();
    workers[0]?.crash();
    await expect(inflight).rejects.toMatchObject({ code: 'WORKER_FAILED' });
    expect(workers[0]?.terminated).toBe(true);
    expect(client.getState()).toMatchObject({ status: 'error', errorCode: 'WORKER_FAILED' });

    await client.retry();
    expect(client.workersCreated).toBe(2);
    expect(client.getState().status).toBe('ready');
    expect(await client.embedQuery('복구')).toHaveLength(DIM);
  });

  it('폐기된 Worker의 늦은 메시지는 무시한다', async () => {
    const { client, workers } = setup();
    await client.init();
    workers[0]?.crash();
    await client.retry();
    const before = client.getState();
    workers[0]?.onmessage?.({ data: { kind: 'state', state: { ...before, status: 'idle' } } });
    expect(client.getState().status).toBe(before.status);
  });

  it('빈 질문은 Worker를 만들지 않고 EMPTY_INPUT', async () => {
    const { client, workers } = setup();
    for (const q of ['', '   ']) await expect(client.embedQuery(q)).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    await expect(client.embedDocument({ text: '' })).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    expect(workers).toHaveLength(0);
  });

  it('dispose 후 Worker가 종료되고 idle이며, 다시 쓰면 새 Worker가 만들어진다', async () => {
    const { client, workers } = setup();
    await client.init();
    await client.dispose();
    expect(workers[0]?.terminated).toBe(true);
    expect(client.getState().status).toBe('idle');
    expect(await client.embedQuery('다시')).toHaveLength(DIM);
    expect(client.workersCreated).toBe(2);
  });

  it('메시지는 직렬화 가능한 값만 포함한다(structuredClone 통과)', async () => {
    const { client } = setup();
    await expect(client.embedDocument({ text: '본문', title: '제목' })).resolves.toMatchObject({ truncated: false });
  });
});
