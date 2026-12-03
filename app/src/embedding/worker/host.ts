/**
 * Worker 안에서 BrowserEmbedder를 구동하는 호스트(환경 독립 — 테스트에서는 가짜 post 함수로 구동한다).
 * 임베딩 코어·다운로드·캐시 로직은 BrowserEmbedder를 그대로 재사용하며 여기서는 메시지만 중계한다.
 * 모델·ONNX 세션은 Worker당 한 번만 만들어진다(BrowserEmbedder.init의 멱등성).
 */
import type { BrowserEmbedder } from '../browser/BrowserEmbedder';
import type { WorkerRequest, WorkerResponse } from './protocol';

export type EmbedderForHost = Pick<BrowserEmbedder, 'init' | 'embedQuery' | 'embedDocument' | 'dispose' | 'stats' | 'getState' | 'subscribe'>;

export function createWorkerHost(embedder: EmbedderForHost, post: (m: WorkerResponse) => void) {
  const sendState = () => post({ kind: 'state', state: embedder.getState() });
  embedder.subscribe(sendState);
  sendState();

  async function run(req: WorkerRequest): Promise<unknown> {
    switch (req.type) {
      case 'init':
        await embedder.init();
        return null;
      case 'embedQuery':
        return embedder.embedQuery(req.text);
      case 'embedDocument':
        return embedder.embedDocument(req.doc);
      case 'stats':
        return { ...embedder.stats };
      case 'dispose':
        await embedder.dispose();
        return null;
    }
  }

  return {
    async handle(req: WorkerRequest): Promise<void> {
      try {
        const value = await run(req);
        post({ kind: 'result', id: req.id, ok: true, value });
      } catch (e) {
        const code = typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : 'RUNTIME_FAILED';
        post({ kind: 'result', id: req.id, ok: false, error: { code, message: e instanceof Error ? e.message : String(e) } });
      }
    },
  };
}
