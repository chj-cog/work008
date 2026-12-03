/** 임베딩 Web Worker 진입점. 로직은 host.ts / BrowserEmbedder에 있다. */
import { BrowserEmbedder } from '../browser/BrowserEmbedder';
import { createWorkerHost } from './host';
import type { WorkerRequest, WorkerResponse } from './protocol';

const ctx = self as unknown as {
  postMessage(m: WorkerResponse): void;
  onmessage: ((e: { data: WorkerRequest }) => void) | null;
};

const host = createWorkerHost(new BrowserEmbedder(), (m) => ctx.postMessage(m));
ctx.onmessage = (e) => {
  void host.handle(e.data);
};
