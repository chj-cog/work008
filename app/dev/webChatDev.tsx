/**
 * 개발 전용 챗봇 하니스 — 웹 자료 기반 개발용·미검증 데이터(app/drafts/web-research, gitignore 대상).
 * 열기: npm run dev → http://localhost:5173/dev/web-chat-dev.html   (제품군 일반 자료 실험군 포함: ?general=1)
 * 프로덕션 번들에 포함되지 않는다(vite build 입력 아님). 데이터 파일이 없으면 안내만 표시한다.
 *
 * - 실제 앱과 같은 ChatApp·ChatController·RagService, **실제 임베딩 모델(Web Worker)과 실제 벡터**를 쓴다.
 * - LLM은 모의 클라이언트다(실제 LLM 호출 없음, 비공식 웹 자료를 외부 서버로 보내지 않는다). 모의 답변은 프롬프트에 담긴 근거 첫 문장을 인용할 뿐이다.
 * - 검색 자격: 기본 dev_unverified(모델 근거만). ?general=1이면 dev_unverified_with_general(제품군 일반 자료는 적용 미확인으로 표시되며 모델 근거가 아님).
 * - 평가 기록은 origin=dev_web으로 저장·집계되어 가상·운영 데이터와 섞이지 않는다. IndexedDB 이름은 manual-ai-dev-web.
 */
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatClient, JsonResult, StreamResult } from '../src/api';
import { ApiError } from '../src/api';
import { createDefaultApiSettings } from '../src/api/settings';
import { createAskFactory, runtimeInfo } from '../src/chat/ragFactory';
import { loadConfig } from '../src/config';
import { loadAppRuntime } from '../src/config/appRuntime';
import { validateDataset } from '../src/data/validators/dataset';
import { getEmbedder } from '../src/embedding/browser';
import { LlmJudge } from '../src/evaluation';
import type { Eligibility } from '../src/retrieval';
import { openAppStorage, type AppStorage } from '../src/storage';
import type { Chunk, Product, VectorStore } from '../src/types';
import { ChatApp } from '../src/ui/chat/ChatApp';
import '../src/styles.css';

const params = new URLSearchParams(location.search);
const eligibility: Eligibility = params.get('general') === '1' ? 'dev_unverified_with_general' : 'dev_unverified';
const config = loadConfig();
const runtime = loadAppRuntime();

// 비공개 초안 폴더의 데이터(없으면 빈 객체). 파일은 저장소에 없고 convert:web-research + embed:docs --draft로 만든다.
const raw = import.meta.glob('../drafts/web-research/**/*.json', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const pick = (suffix: string): unknown => {
  const k = Object.keys(raw).find((p) => p.endsWith(suffix));
  return k ? JSON.parse(raw[k] as string) : null;
};

interface Seed {
  id: string;
  question: string;
  questionType: string;
  originalModelName: string;
  expectedDraft: string;
}
interface Prov {
  group: 'model' | 'general';
  officialness: 'official' | 'unofficial';
}

const metrics = { totalMs: 1, firstTokenMs: 1, status: 200, model: 'mock-model', finishReason: 'stop', usage: null };
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });

function makeMockClient(chunks: readonly Chunk[]): Pick<ChatClient, 'streamChatResult'> {
  const byId = new Map(chunks.map((c) => [c.id, c]));
  const ids = chunks.map((c) => c.id);
  return {
    async streamChatResult(messages, options, onText): Promise<StreamResult> {
      const signal = options?.signal;
      const prompt = messages.map((m) => m.content).join('\n');
      // 프롬프트에 실제로 담긴 근거 중 첫 번째를 인용하는 모의 답변(실제 LLM 아님)
      const present = ids.filter((id) => prompt.includes(id)).sort((a, b) => prompt.indexOf(a) - prompt.indexOf(b));
      const first = present[0];
      const sentence = first ? (byId.get(first)?.text.split(/(?<=[.다])\s/)[0] ?? '') : '';
      const full = first ? `[응답유형: answered]\n${sentence} [근거:${first}]` : '[응답유형: no_evidence]\n제공된 자료에서는 확인되지 않습니다.';
      let text = '';
      for (let i = 0; i < full.length; i += 8) {
        if (signal?.aborted) return { text, reasoning: '', completed: false, doneSeen: false, metrics, error: new ApiError('aborted', '사용자가 중지했습니다.'), cancelledByClient: true };
        const piece = full.slice(i, i + 8);
        text += piece;
        onText?.(piece);
        await sleep(20, signal);
      }
      return { text, reasoning: '', completed: true, doneSeen: true, metrics, error: null, cancelledByClient: false };
    },
  };
}

const mockJudge = {
  async completeJsonResult(): Promise<JsonResult> {
    await sleep(150);
    const value = { grounded: 'pass', noHalluc: 'pass', cited: 'pass', refusal: 'na', modelMatch: 'pass', safety: 'na', score: 3, issueKind: 'none', missingConditions: [], unsupportedClaims: [], comment: '모의 Judge(개발용) 응답입니다. 실제 평가가 아닙니다.' };
    return { value, rawText: JSON.stringify(value), metrics: { ...metrics, model: 'mock-judge' } };
  },
};

function fillQuestion(q: string): void {
  const ta = document.querySelector<HTMLTextAreaElement>('textarea[placeholder^="질문을"]');
  if (!ta) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(ta, q);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
}

type Loaded = { products: Product[]; chunks: Chunk[]; vectors: VectorStore; seeds: Seed[]; prov: Record<string, Prov> };

function Harness() {
  const [storage, setStorage] = useState<AppStorage | null>(null);
  const [data, setData] = useState<Loaded | 'missing' | { error: string } | null>(null);
  const embedder = useMemo(() => getEmbedder(), []);

  useEffect(() => {
    void openAppStorage('manual-ai-dev-web').then(setStorage);
    void (async () => {
      const products = pick('/out/products.json') as Product[] | null;
      const chunks = pick('/out/chunks.json') as Chunk[] | null;
      const vectors = pick('/out/vectors.json') as VectorStore | null;
      const manifest = pick('/out/manifest.json');
      if (!products || !chunks || !vectors || !manifest) return setData('missing');
      // 공개 규칙(reuse/applicability)만 건너뛰는 초안 검증. 형태·참조·벡터·해시는 모두 검증한다.
      const v = await validateDataset({ products, chunks, vectors, manifest }, { allowedManufacturers: ['lg'], allowedCategories: ['washer', 'refrigerator', 'air_conditioner'], mode: 'draft' });
      if (!v.ok) return setData({ error: v.issues.filter((i) => i.severity === 'error').map((i) => `${i.code} ${i.path}`).join('; ') });
      setData({ products, chunks, vectors, seeds: (pick('/eval-seeds.json') as Seed[] | null) ?? [], prov: (pick('/provenance.json') as Record<string, Prov> | null) ?? {} });
    })();
  }, []);

  const ready = data && data !== 'missing' && !('error' in data) ? data : null;
  const createAsk = useMemo(
    () => (ready ? createAskFactory({ dataset: ready, embedder, config, runtime, clientFactory: () => makeMockClient(ready.chunks), eligibility }) : () => () => Promise.reject(new Error('준비 중'))),
    [ready, embedder],
  );

  if (data === 'missing') return <p className="page muted">개발용 데이터가 없습니다. <code>npm run convert:web-research -- --input &lt;폴더&gt;</code> 후 <code>npm run embed:docs -- --draft …</code>를 실행하세요(docs/deployment.md).</p>;
  if (data && 'error' in data) return <p className="page muted" role="alert">개발용 데이터 검증 실패: {data.error}</p>;
  if (!storage || !ready) return <p className="page muted">불러오는 중…</p>;

  const chunkById = new Map(ready.chunks.map((c) => [c.id, c]));
  const productById = new Map(ready.products.map((p) => [p.id, p]));
  return (
    <>
      <ChatApp
        loadState="ready"
        products={ready.products}
        errorCount={0}
        chunkTextOf={(id) => chunkById.get(id)?.text ?? null}
        storage={storage}
        createAsk={createAsk}
        runtime={runtimeInfo(runtime)}
        initialSettings={{ ...createDefaultApiSettings({ defaultBaseUrl: 'https://mock.invalid', defaultModel: 'mock-model' }) }}
        saveSettings={() => true}
        checkConnection={async (s) => ({ ok: true, models: ['mock-model'], modelFound: s.model === 'mock-model', error: null, metrics })}
        embedder={embedder}
        maxQuestionChars={config.prompt.maxQuestionChars}
        dataOrigin="dev_web"
        evaluation={{
          defaultOrigin: 'dev_web',
          notice: '[개발용·미검증] 웹 자료 기반 데이터·모의 Judge — 공식 매뉴얼 기반 평가가 아닙니다',
          evidenceOf: (id) => {
            const c = chunkById.get(id);
            return c ? { chunkId: c.id, docTitle: c.docTitle, section: c.section, modelName: productById.get(c.productIds[0] ?? '')?.modelName ?? '', text: c.text } : null;
          },
          judge: () => new LlmJudge({ client: mockJudge, judgeModel: 'mock-judge' }),
        }}
        devBanner={`[개발용·미검증] 웹 자료 기반 데이터(비공식 자료 포함) · 모의 LLM · 검색 자격 ${eligibility} — 공식 매뉴얼 답변이 아닙니다`}
      />
      <details className="page muted" style={{ position: 'fixed', bottom: 0, right: 0, background: 'var(--surface)', maxWidth: 420, maxHeight: '60vh', overflow: 'auto', padding: 8, zIndex: 20 }}>
        <summary>평가 질문 초안 {ready.seeds.length}개 (사람 확정 정답 아님)</summary>
        <p>제품을 먼저 등록·선택한 뒤 질문을 눌러 입력창에 채웁니다. {eligibility === 'dev_unverified' ? '제품군 일반 자료 제외(기본)' : '제품군 일반 자료 포함(실험군)'}.</p>
        <ul>
          {ready.seeds.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => fillQuestion(s.question)} title={`기대(초안): ${s.expectedDraft}`}>{s.originalModelName} · {s.questionType} · {s.question}</button>
            </li>
          ))}
        </ul>
        <p>
          청크 {ready.chunks.length}개: 모델 근거 {Object.values(ready.prov).filter((p) => p.group === 'model').length} · 제품군 일반 {Object.values(ready.prov).filter((p) => p.group === 'general').length} · 비공식 {Object.values(ready.prov).filter((p) => p.officialness === 'unofficial').length}
        </p>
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
