/** BrowserEmbedder/WorkerEmbedder 테스트용 가짜 환경: 작은 가짜 모델 파일 4개, 가짜 fetch/Cache/런타임. 실제 모델·네트워크가 아니다. */
import { createHash } from 'node:crypto';
import type { BrowserRuntime } from '../../src/embedding/browser/BrowserEmbedder';
import { loadEmbeddingConfig, type EmbeddingConfig } from '../../src/embedding';

export const real = loadEmbeddingConfig();
export const DIM = real.dimension;

/** 작은 가짜 모델 파일 4개로 구성된 설정(크기·sha256이 실제 바이트와 일치). */
export function makeEnv() {
  const contents: Record<string, Uint8Array> = {};
  const files = {} as EmbeddingConfig['files'];
  for (const key of Object.keys(real.files) as (keyof EmbeddingConfig['files'])[]) {
    const isJson = key === 'tokenizer' || key === 'tokenizerConfig';
    const bytes = new TextEncoder().encode(isJson ? JSON.stringify({ fake: key, pad: 'x'.repeat(50) }) : `fake-${key}-${'x'.repeat(50)}`);
    const path = real.files[key].path;
    contents[path] = bytes;
    files[key] = { ...real.files[key], path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } as never;
  }
  const config: EmbeddingConfig = { ...real, files };

  const counts: Record<string, number> = {};
  const behavior = { failNext: 0, corrupt: false };
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    const path = Object.keys(contents).find((p) => url.endsWith(p));
    if (!path) return new Response('nf', { status: 404 });
    counts[path] = (counts[path] ?? 0) + 1;
    if (behavior.failNext > 0) {
      behavior.failNext -= 1;
      return new Response('err', { status: 503 });
    }
    const body = behavior.corrupt ? new TextEncoder().encode('X'.repeat(contents[path]!.length)) : contents[path]!;
    return new Response(body as BufferSource, { status: 200 });
  };

  let sessions = 0;
  const runtime: BrowserRuntime = {
    createTokenizer: () => ({ encode: (t) => ({ ids: [2, ...Array.from(t, (c) => c.charCodeAt(0) % 500), 1], attention_mask: Array.from({ length: t.length + 2 }, () => 1) }) }),
    createRunner: async () => {
      sessions += 1;
      return {
        run: async ({ ids }) => ({ sentenceEmbedding: Array.from({ length: DIM }, (_, i) => ((ids.length + i) % 5) + 1) }),
        dispose: async () => undefined,
      };
    },
  };
  let runtimeLoads = 0;
  const loadRuntime = async () => {
    runtimeLoads += 1;
    return runtime;
  };
  return { config, fetchFn, counts, behavior, loadRuntime, sessions: () => sessions, runtimeLoads: () => runtimeLoads };
}

/** 메모리 Cache 구현 */
export function memoryCacheStorage(opts: { failOpen?: boolean; failPut?: boolean } = {}): CacheStorage {
  const store = new Map<string, Uint8Array>();
  const cache = {
    async match(url: string) {
      const b = store.get(url);
      return b ? new Response(b as BufferSource) : undefined;
    },
    async put(url: string, res: Response) {
      if (opts.failPut) throw new Error('quota');
      store.set(url, new Uint8Array(await res.arrayBuffer()));
    },
    async delete(url: string) {
      return store.delete(url);
    },
  } as unknown as Cache;
  return {
    open: async () => {
      if (opts.failOpen) throw new Error('blocked');
      return cache;
    },
  } as unknown as CacheStorage;
}

