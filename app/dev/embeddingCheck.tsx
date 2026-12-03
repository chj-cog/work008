/**
 * 개발 전용 브라우저 임베딩 점검 하니스. 프로덕션 번들에 포함되지 않는다(vite build 입력은 index.html뿐).
 * 열기: npm run dev → http://localhost:5173/dev/embedding-check.html
 *   ?autorun=1  마운트 시 init()을 호출한다 (StrictMode 이중 effect 검증용)
 *   ?nocache=1  Cache API를 쓰지 않는다 (메인 스레드 모드 전용)
 *   ?worker=1   임베딩을 Web Worker에서 실행한다 (기본은 메인 스레드)
 * 결과는 window.__embeddingCheck 로 노출되고, 완료 시 개발 서버(/__dev/save-embedding)가 .tmp/ 에 저장한다.
 */
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { cosine, checkEmbedding, loadEmbeddingConfig } from '../src/embedding';
import { BrowserEmbedder, useEmbedderState, WorkerEmbedder } from '../src/embedding/browser';
import { createEmbeddingWorker } from '../src/embedding/worker/createWorker';
import { EMBEDDING_SENTENCES } from '../tests/fixtures/embedding-sentences';

const params = new URLSearchParams(location.search);
const config = loadEmbeddingConfig();

// 모듈 단위 싱글턴 (앱의 getBrowserEmbedder와 같은 방식). nocache면 별도 인스턴스.
const useWorker = params.get('worker') === '1';
const embedder: BrowserEmbedder | WorkerEmbedder = useWorker
  ? new WorkerEmbedder(createEmbeddingWorker)
  : new BrowserEmbedder({ cacheStorage: params.get('nocache') === '1' ? null : undefined });

/** 메인 스레드가 멈춘 정도(최대 타이머 지연, ms)를 잰다. */
function monitorLag(): () => number {
  let last = performance.now();
  let max = 0;
  const id = setInterval(() => {
    const now = performance.now();
    max = Math.max(max, now - last - 10);
    last = now;
  }, 10);
  return () => {
    clearInterval(id);
    // 마지막 틱 이후 정지 구간도 포함한다(스레드가 막혀 틱이 한 번도 못 돈 경우를 놓치지 않기 위해).
    return Math.round(Math.max(max, performance.now() - last - 10));
  };
}

interface CheckResult {
  mode: 'worker' | 'main';
  loadMs: number | null;
  /** 모델 로드(init) 동안 메인 스레드의 최대 정지 시간(ms) */
  initMaxLagMs: number | null;
  /** 문장 임베딩 동안 메인 스레드의 최대 정지 시간(ms) */
  embedMaxLagMs: number | null;
  timesMs: Record<string, number>;
  vectors: Record<string, number[]>;
  checks: Record<string, { ok: boolean; norm: number; problems: string[] }>;
  similarity: Record<string, number>;
  emptyQuery: string | null;
  error: string | null;
  done: boolean;
}

const result: CheckResult = { mode: useWorker ? 'worker' : 'main', loadMs: null, initMaxLagMs: null, embedMaxLagMs: null, timesMs: {}, vectors: {}, checks: {}, similarity: {}, emptyQuery: null, error: null, done: false };
declare global {
  interface Window {
    __embeddingCheck: { result: CheckResult; embedder: BrowserEmbedder | WorkerEmbedder; run: () => Promise<CheckResult>; mountCount: () => number };
  }
}
let mounts = 0;
let running: Promise<CheckResult> | null = null;

function run(): Promise<CheckResult> {
  running ??= (async () => {
    try {
      const t0 = performance.now();
      const stopInit = monitorLag();
      await embedder.init();
      result.initMaxLagMs = stopInit();
      result.loadMs = Math.round(performance.now() - t0);
      const stopEmbed = monitorLag();
      for (const s of EMBEDDING_SENTENCES) {
        const t = performance.now();
        const v = s.kind === 'query' ? await embedder.embedQuery(s.text) : (await embedder.embedDocument({ text: s.text })).vector;
        result.timesMs[s.id] = Math.round(performance.now() - t);
        result.vectors[s.id] = v;
        const c = checkEmbedding(v, { dimension: config.dimension, normTolerance: config.verify.normTolerance, expectNormalized: true });
        result.checks[s.id] = { ok: c.ok, norm: c.norm, problems: c.problems };
      }
      result.embedMaxLagMs = stopEmbed();
      const g = (id: string): number[] => result.vectors[id] ?? [];
      result.similarity = {
        'sim-q~sim-d': cosine(g('sim-q'), g('sim-d')),
        'sim-q~unrel-d': cosine(g('sim-q'), g('unrel-d')),
        'code-q~code-d': cosine(g('code-q'), g('code-d')),
        'same-a~same-b': cosine(g('same-a'), g('same-b')),
      };
      try {
        await embedder.embedQuery('   ');
        result.emptyQuery = 'no error (unexpected)';
      } catch (e) {
        result.emptyQuery = e instanceof Error ? `${e.name}: ${(e as { code?: string }).code}` : String(e);
      }
    } catch (e) {
      result.error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    result.done = true;
    if (params.get('save') === '1') {
      await fetch('/__dev/save-embedding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ environment: 'browser', model: `${config.model.repo}@${config.model.revision}`, vectors: result.vectors }),
      });
    }
    return result;
  })();
  return running;
}

window.__embeddingCheck = { result, embedder, run, mountCount: () => mounts };

function Panel() {
  const state = useEmbedderState(embedder);
  const [, force] = useState(0);
  useEffect(() => {
    mounts += 1;
    if (params.get('autorun') === '1') void run().then(() => force((n) => n + 1));
  }, []);
  const pct = state.progress.totalBytes ? Math.round((state.progress.loadedBytes / state.progress.totalBytes) * 100) : 0;
  return (
    <main style={{ fontFamily: 'sans-serif', padding: 16 }}>
      <h1>임베딩 점검 (개발 전용)</h1>
      <p>
        상태: <b id="status">{state.status}</b> · 진행 {pct}% ({state.progress.loadedBytes}/{state.progress.totalBytes}) · 파일 {state.progress.currentFile ?? '-'} · 캐시 사용 {String(state.progress.usedCache)} · Cache API {String(state.cacheAvailable)}
      </p>
      {state.error && <p role="alert">오류({state.errorCode}): {state.error}</p>}
      <button onClick={() => void run().then(() => force((n) => n + 1))}>점검 실행</button>
      <pre id="out">{result.done ? JSON.stringify({ ...result, vectors: Object.keys(result.vectors) }, null, 2) : '대기 중 — 점검 실행을 누르세요 (첫 화면에서는 모델을 받지 않습니다).'}</pre>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root 없음');
createRoot(root).render(
  <StrictMode>
    <Panel />
  </StrictMode>,
);
