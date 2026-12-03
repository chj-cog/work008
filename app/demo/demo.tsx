/**
 * 공개 데모(가상 데이터 + 모의 LLM + 가상 임베더). 실제 제품 정보·실제 LLM·실제 검색이 아니다.
 * 운영 앱(index.html)과 별도 입구(demo/demo.html)이며, 운영 데이터가 준비되면 데모 링크를 제거한다.
 * 열기: npm run dev → http://localhost:5173/demo/demo.html
 * 실제 앱과 같은 ChatApp·ChatController·RagService를 쓰고, 데이터셋·임베더·LLM 클라이언트만 가상으로 바꾼다.
 * 모의 LLM은 질문 속 표식으로 동작을 고른다(화면 하단 안내 참조). 실제 LLM 호출이나 실제 제품 정보는 없다.
 *   ?embed=slow   검색 모델 내려받기 진행 상태를 흉내 낸다(검증 용도).
 */
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatClient, StreamResult } from '../src/api';
import { ApiError } from '../src/api';
import type { JsonResult } from '../src/api';
import { LlmJudge } from '../src/evaluation';
import { createDefaultApiSettings } from '../src/api/settings';
import { createAskFactory, runtimeInfo } from '../src/chat/ragFactory';
import { loadConfig } from '../src/config';
import { loadAppRuntime } from '../src/config/appRuntime';
import type { EmbedderState } from '../src/embedding/browser';
import type { EmbedderLike } from '../src/embedding/browser';
import { openAppStorage, type AppStorage } from '../src/storage';
import { ChatApp } from '../src/ui/chat/ChatApp';
import '../src/styles.css';
import { RAG_CHUNKS, RAG_PRODUCTS } from '../tests/fixtures/rag-dataset';
import { buildFakeStore, fakeVector } from '../tests/fixtures/fake-embedder';
import type { VectorStore } from '../src/types';

const params = new URLSearchParams(location.search);
const config = loadConfig();
const runtime = loadAppRuntime();
const emptyProducts = params.get('empty') === '1';
const products = emptyProducts ? [] : RAG_PRODUCTS;
const chunks = emptyProducts ? [] : RAG_CHUNKS;

// ---- 가상 임베더 (실제 모델이 아니다) ----
function makeEmbedder(): EmbedderLike {
  let state: EmbedderState = { status: params.get('embed') === 'slow' ? 'idle' : 'ready', progress: { loadedBytes: 0, totalBytes: 0, currentFile: null, usedCache: false } as EmbedderState['progress'], error: null, errorCode: null, cacheAvailable: true, embedding: 0, lastEmbedError: null };
  const listeners = new Set<() => void>();
  const set = (s: Partial<EmbedderState>) => {
    state = { ...state, ...s };
    listeners.forEach((l) => l());
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let initP: Promise<void> | null = null;
  const init = async () => {
    if (state.status === 'ready') return;
    initP ??= (async () => {
      set({ status: 'downloading', progress: { ...state.progress, totalBytes: 100, loadedBytes: 10 } });
      for (const p of [40, 70, 100]) {
        await sleep(400);
        set({ progress: { ...state.progress, totalBytes: 100, loadedBytes: p } });
      }
      set({ status: 'ready' });
    })();
    await initP;
  };
  return {
    init,
    retry: async () => {
      initP = null;
      await init();
    },
    embedQuery: async (t) => {
      await init();
      return fakeVector(t);
    },
    getState: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    dispose: async () => undefined,
  };
}

// ---- 모의 LLM 클라이언트 ----
const knownIds = RAG_CHUNKS.map((c) => c.id);
const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));
const metrics = { totalMs: 1, firstTokenMs: 1, status: 200, model: 'mock-model', finishReason: 'stop', usage: null };
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });

function scriptedAnswer(question: string, promptText: string): string {
  const ids = knownIds.filter((id) => promptText.includes(id));
  const id = ids[0];
  const sentence = id ? (chunkById.get(id)?.text.split(/(?<=[.다])\s/)[0] ?? '') : '';
  if (promptText.includes('r200-zz9q4') && !question.includes('[위반]')) return '[응답유형: answered]\n전원을 끄고 30분간 식힌 뒤 다시 사용하십시오. [근거:r200-zz9q4]';
  if (promptText.includes('r200-zz9q4')) return '[응답유형: answered]\n잠시 기다렸다가 사용하시면 됩니다. [근거:r200-zz9q4]'; // 필수 조건 누락 → 제한 답변
  if (!id) return '[응답유형: no_evidence]\n제공된 자료에서는 확인되지 않습니다.';
  const bad = question.includes('[잘못된출처]') ? ' [근거:nonexistent-id]' : '';
  const nocite = question.includes('[출처없음]');
  return `[응답유형: answered]\n${sentence}${nocite ? '' : ` [근거:${id}]`}${bad}`;
}

const mockClient: Pick<ChatClient, 'streamChatResult'> = {
  async streamChatResult(messages, options, onText): Promise<StreamResult> {
    const signal = options?.signal;
    const prompt = messages.map((m) => m.content).join('\n');
    const last = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const base = { reasoning: '', doneSeen: true, metrics };
    if (last.includes('[오류]')) {
      await sleep(300, signal);
      return { ...base, text: '', completed: false, doneSeen: false, error: new ApiError('network', '네트워크 연결에 실패했습니다.', { hint: '모의 오류(개발용)' }), cancelledByClient: false };
    }
    const full = scriptedAnswer(last, prompt);
    const slow = last.includes('[느림]');
    let text = '';
    const step = slow ? 2 : 6;
    for (let i = 0; i < full.length; i += step) {
      if (signal?.aborted) return { ...base, text, completed: false, doneSeen: false, error: new ApiError('aborted', '사용자가 중지했습니다.'), cancelledByClient: true };
      const piece = full.slice(i, i + step);
      text += piece;
      onText?.(piece);
      await sleep(slow ? 200 : 25, signal);
      if (last.includes('[끊김]') && i > 20) return { ...base, text, completed: false, doneSeen: false, error: new ApiError('stream_interrupted', '스트림이 끊겼습니다.'), cancelledByClient: false };
    }
    return { ...base, text, completed: true, error: null, cancelledByClient: false };
  },
};

// ---- 모의 Judge (실제 평가가 아니다: 질문 속 표식으로 동작을 고른다) ----
const judgeMetrics = { totalMs: 1, firstTokenMs: null, status: 200, model: 'mock-judge', finishReason: 'stop', usage: null };
const mockJudgeClient = {
  async completeJsonResult(messages: { role: string; content: string }[]): Promise<JsonResult> {
    const text = messages.map((m) => m.content).join(' ');
    await sleep(150);
    if (text.includes('[Judge오류]')) throw new ApiError('timeout', '모의 Judge 시간 초과(개발용)');
    if (text.includes('[Judge깨짐]')) return { value: { grounded: 'pass', score: 9 }, rawText: '{}', metrics: judgeMetrics };
    const fail = text.includes('[Judge불합격]');
    const value = {
      grounded: fail ? 'fail' : 'pass',
      noHalluc: 'pass',
      cited: fail ? 'fail' : 'pass',
      refusal: 'na',
      modelMatch: 'pass',
      safety: 'na',
      score: fail ? 2 : 4,
      issueKind: fail ? 'answer_error' : 'none',
      missingConditions: [],
      unsupportedClaims: fail ? ['(모의) 근거에 없는 주장'] : [],
      comment: '모의 Judge(개발용) 응답입니다. 실제 평가가 아닙니다.',
    };
    return { value, rawText: JSON.stringify(value), metrics: judgeMetrics };
  },
};

function Harness() {
  const [storage, setStorage] = useState<AppStorage | null>(null);
  const [vectors, setVectors] = useState<VectorStore | null>(null);
  const embedder = useMemo(() => makeEmbedder(), []);

  useEffect(() => {
    void openAppStorage('manual-ai-demo').then(setStorage);
    void buildFakeStore(chunks).then(setVectors);
  }, []);

  const createAsk = useMemo(
    () => (vectors ? createAskFactory({ dataset: { products, chunks, vectors }, embedder, config, runtime, clientFactory: () => mockClient }) : () => () => Promise.reject(new Error('준비 중'))),
    [vectors, embedder],
  );
  if (!storage || !vectors) return <p className="page muted">불러오는 중…</p>;
  const textById = new Map(chunks.map((c) => [c.id, c.text]));
  return (
    <>
      <ChatApp
        loadState={emptyProducts ? 'empty' : 'ready'}
        products={products}
        errorCount={0}
        chunkTextOf={(id) => textById.get(id) ?? null}
        storage={storage}
        createAsk={createAsk}
        runtime={runtimeInfo(runtime)}
        initialSettings={{ ...createDefaultApiSettings({ defaultBaseUrl: 'https://mock.invalid', defaultModel: 'mock-model' }) }}
        saveSettings={() => true}
        checkConnection={async (s) => ({ ok: true, models: ['mock-model'], modelFound: s.model === 'mock-model', error: null, metrics })}
        embedder={embedder}
        maxQuestionChars={config.prompt.maxQuestionChars}
        dataOrigin="fixture"
        evaluation={{
          defaultOrigin: 'fixture',
          notice: '데모: 가상 데이터·모의 Judge — 실제 평가 결과가 아닙니다',
          evidenceOf: (id) => {
            const c = chunkById.get(id);
            return c ? { chunkId: c.id, docTitle: c.docTitle, section: c.section, modelName: products.find((p) => p.id === c.productIds[0])?.modelName ?? '', text: c.text } : null;
          },
          judge: () => new LlmJudge({ client: mockJudgeClient, judgeModel: 'mock-judge' }),
        }}
        devBanner="데모: 가상 제품(testco)·모의 답변입니다 — 실제 제품 정보·실제 AI 답변이 아닙니다"
      />
      <details className="page muted" style={{ position: 'fixed', bottom: 0, right: 0, background: 'var(--surface)', maxWidth: 360, padding: 8, zIndex: 20 }}>
        <summary>개발용 모의 LLM 표식</summary>
        <ul>
          <li>[느림] 천천히 스트리밍(중지 확인)</li>
          <li>[오류] 서버 연결 오류</li>
          <li>[끊김] 스트림 중단</li>
          <li>[잘못된출처] 존재하지 않는 출처 ID 포함</li>
          <li>[출처없음] 출처 표시 없는 답변</li>
          <li>[위반] TC-200 + ZZ-9Q4 질문 시 안전 조건 누락 → 제한 답변</li>
          <li>[Judge불합격] [Judge오류] [Judge깨짐] 평가 화면의 모의 Judge 동작(질문에 포함)</li>
        </ul>
      </details>
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root 요소를 찾을 수 없습니다.');
createRoot(root).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
