import { createApiClientConfig, type ApiClientConfig, type ClientOverrides, type FetchLike } from '../../src/api';
import { loadConfig } from '../../src/config';

/** 테스트 전용 가짜 값. 실제 키·주소가 아니다. */
export const FAKE_KEY = 'FAKE-KEY-0123456789';
export const FAKE_URL = 'https://example-tunnel.ngrok-free.app';

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

export type Handler = (call: RecordedCall, init: RequestInit) => Response | Promise<Response>;

export function mockFetch(handler: Handler): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchFn: FetchLike = async (input, init) => {
    const rec: RecordedCall = {
      url: input,
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string>) },
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
    };
    calls.push(rec);
    return handler(rec, init);
  };
  return { fetch: fetchFn, calls };
}

export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export function htmlResponse(status = 200): Response {
  return new Response('<!DOCTYPE html><html><body>ngrok warning</body></html>', { status, headers: { 'content-type': 'text/html' } });
}

export interface SseOptions {
  /** 청크를 다 보낸 뒤: close(정상 종료), hang(멈춤), error(스트림 오류) */
  end?: 'close' | 'hang' | 'error';
  onCancel?: () => void;
}

/** 청크 배열(문자열은 UTF-8 인코딩, Uint8Array는 그대로)로 SSE 응답을 만든다. */
export function sseResponse(chunks: (string | Uint8Array)[], opts: SseOptions = {}): Response {
  const enc = new TextEncoder();
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) {
        const c = chunks[i++] as string | Uint8Array;
        controller.enqueue(typeof c === 'string' ? enc.encode(c) : c);
        return;
      }
      if (opts.end === 'hang') return new Promise<void>(() => undefined);
      if (opts.end === 'error') {
        controller.error(new TypeError('network error'));
        return;
      }
      controller.close();
    },
    cancel() {
      opts.onCancel?.();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export const sseData = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`;
export const deltaEvent = (content: string | null, extra: Record<string, unknown> = {}, finish: string | null = null): string =>
  sseData({ model: 'test-model', choices: [{ index: 0, delta: { content, ...extra }, finish_reason: finish }] });

export function testConfig(over: ClientOverrides = {}, settings: Partial<{ baseUrl: string; model: string; apiKey: string }> = {}): ApiClientConfig {
  const c = loadConfig();
  return createApiClientConfig(
    { baseUrl: FAKE_URL, model: 'test-model', apiKey: FAKE_KEY, ...settings },
    c.api,
    c.apiProfiles,
    over,
  );
}

/** abort되면 AbortError로 reject하는 영원히 끝나지 않는 fetch 응답 */
export function hangingFetch(init: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  });
}

export async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}
