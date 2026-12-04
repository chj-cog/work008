/**
 * 고장 진단 도우미 MVP 화면. 열기: npm run dev → http://localhost:5173/mvp/mvp.html
 * - 기본: 규칙 기반 봇(mvp/engine.ts, 서버 불필요).
 * - AI 연결 설정(주소·모델)을 저장하면 LLM 대화 모드(mvp/llm.ts)로 동작하고, 실패하면 그 턴만 규칙 봇으로 답한다.
 * - `?mock=1`: 서버 없이 AI 모드 흐름을 확인하는 모의 LLM(실제 AI 아님).
 * API 키는 메모리에서만 유지한다(저장하지 않음).
 */
import { StrictMode, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClientConfig, createOpenAiClient, validateApiSettings, type ConnectionCheck } from '../src/api';
import { createDefaultApiSettings } from '../src/api/settings';
import { loadConfig } from '../src/config';
import { createLocalSettingsStore, type StorageLike } from '../src/storage';
import type { ApiSettings } from '../src/types';
import { respond, start, type Reply, type State } from './engine';
import { respondWithLlm, type HistoryEntry, type LlmClient } from './llm';
import { createMockLlm } from './mockLlm';
import './mvp.css';

interface Line {
  id: number;
  role: 'bot' | 'user';
  text: string;
  options?: string[];
  /** AI(LLM)가 만든 답변 여부 */
  ai?: boolean;
  /** 기본 모드로 되돌린 사유 */
  note?: string;
}

const config = loadConfig();
const THINK_MS = 350;
let seq = 0;
const line = (role: Line['role'], text: string, extra: Partial<Line> = {}): Line => ({ id: ++seq, role, text, ...extra });
const toLines = (replies: Reply[], extra: Partial<Line> = {}) => replies.map((r) => line('bot', r.text, { options: r.options, ...extra }));

function pickStorage(): StorageLike {
  try {
    const s = window.localStorage;
    s.getItem('manual-ai.probe');
    return s;
  } catch {
    const mem = new Map<string, string>();
    return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) };
  }
}

type Mode = 'rules' | 'ai' | 'mock';

/** 서버 종류: vLLM은 chat_template_kwargs를 보내고, 일반 OpenAI 호환(Ollama 등)은 보내지 않는다. */
type ServerProfile = 'vllm' | 'openai-compatible';
const PROFILE_KEY = 'manual-ai.mvpServerProfile';
const OLLAMA_URL = 'http://localhost:11434';
function loadProfile(): ServerProfile {
  try {
    return pickStorage().getItem(PROFILE_KEY) === 'openai-compatible' ? 'openai-compatible' : 'vllm';
  } catch {
    return 'vllm';
  }
}
function saveProfile(p: ServerProfile): void {
  try {
    pickStorage().setItem(PROFILE_KEY, p);
  } catch {
    /* 저장소를 쓸 수 없으면 이 세션에서만 적용 */
  }
}

function Chat() {
  const useMock = useMemo(() => new URLSearchParams(location.search).get('mock') === '1', []);
  const [store] = useState(() => createLocalSettingsStore(pickStorage()));
  const [settings, setSettings] = useState<ApiSettings>(() => store.load() ?? createDefaultApiSettings(config.api));
  const [aiOn, setAiOn] = useState(true);
  const [profile, setProfile] = useState<ServerProfile>(loadProfile);
  const [mockClient] = useState<LlmClient | null>(() => (useMock ? createMockLlm() : null));

  const [initial] = useState(start);
  const [state, setState] = useState<State>(initial.state);
  const [lines, setLines] = useState<Line[]>(() => toLines(initial.replies));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const epoch = useRef(0);
  const abort = useRef<AbortController | null>(null);

  const configured = settings.baseUrl.trim() !== '' && settings.model.trim() !== '';
  const mode: Mode = mockClient ? 'mock' : configured && aiOn ? 'ai' : 'rules';

  const realClient = useMemo<LlmClient | null>(() => {
    if (!configured) return null;
    try {
      return createOpenAiClient(createApiClientConfig(settings, config.api, config.apiProfiles, { maxTokens: 700, judgeTemperature: 0.3, serverProfile: profile }));
    } catch {
      return null;
    }
  }, [configured, settings, profile]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, busy]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      abort.current?.abort();
    },
    [],
  );

  const send = async (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    const history: HistoryEntry[] = lines.map((l) => ({ role: l.role === 'user' ? 'user' : 'assistant', content: l.text }));
    const my = ++epoch.current;
    setLines((l) => [...l, line('user', text)]);
    setInput('');
    setBusy(true);

    const client = mockClient ?? realClient;
    if (mode !== 'rules' && client) {
      const ctl = new AbortController();
      abort.current = ctl;
      const outcome = await respondWithLlm({ client, history, signal: ctl.signal }, state, text);
      if (my !== epoch.current) return; // 처음부터 눌러 취소된 응답은 버린다
      setState(outcome.turn.state);
      setLines((l) => [...l, ...toLines(outcome.turn.replies, outcome.source === 'llm' ? { ai: true } : { note: outcome.reason })]);
      setBusy(false);
      return;
    }
    const turn = respond(state, text);
    timer.current = setTimeout(() => {
      if (my !== epoch.current) return;
      setState(turn.state);
      setLines((l) => [...l, ...toLines(turn.replies)]);
      setBusy(false);
    }, THINK_MS);
  };

  const restart = () => {
    epoch.current++;
    if (timer.current) clearTimeout(timer.current);
    abort.current?.abort();
    const t = start();
    setState(t.state);
    setLines(toLines(t.replies));
    setBusy(false);
    setInput('');
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };
  const lastId = lines[lines.length - 1]?.id;
  const chip = mode === 'ai' ? 'AI 모드' : mode === 'mock' ? '모의 AI' : '기본 모드';

  return (
    <div className="mvp">
      <header className="mvp-head">
        <h1>고장 진단 도우미</h1>
        <span className="mvp-tag" data-mode={mode}>{chip}</span>
        <button type="button" onClick={restart}>처음부터</button>
      </header>
      {!mockClient ? (
        <ConnectionPanel
          settings={settings}
          aiOn={aiOn}
          onAiOn={setAiOn}
          profile={profile}
          onProfile={(p) => {
            saveProfile(p);
            setProfile(p);
          }}
          onSave={(s) => {
            store.save(s);
            setSettings(s);
          }}
        />
      ) : null}
      <div className="mvp-log" ref={logRef} role="log" aria-live="polite">
        {lines.map((l) => (
          <div key={l.id} style={{ display: 'contents' }}>
            <div className={`msg ${l.role}`} data-role={l.role} data-ai={l.ai ? '1' : undefined}>{l.text}</div>
            {l.note ? <div className="msg-note">기본 모드로 답했어요 — {l.note}</div> : null}
            {l.options?.length ? (
              <div className="opts" role="group" aria-label="선택지">
                {l.options.map((o) => (
                  <button key={o} type="button" disabled={busy || l.id !== lastId} onClick={() => void send(o)}>{o}</button>
                ))}
              </div>
            ) : null}
          </div>
        ))}
        {busy ? <div className="msg bot typing" aria-label="답변 작성 중">…</div> : null}
      </div>
      <form className="mvp-form" onSubmit={onSubmit}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="예: 삼성 모니터가 고장 났어" aria-label="메시지 입력" maxLength={300} autoFocus />
        <button type="submit" disabled={busy || !input.trim()}>보내기</button>
      </form>
    </div>
  );
}

function ConnectionPanel({ settings, aiOn, onAiOn, profile, onProfile, onSave }: { settings: ApiSettings; aiOn: boolean; onAiOn: (v: boolean) => void; profile: ServerProfile; onProfile: (p: ServerProfile) => void; onSave: (s: ApiSettings) => void }) {
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [model, setModel] = useState(settings.model);
  const [apiKey, setApiKey] = useState(settings.apiKey);
  const [msg, setMsg] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [models, setModels] = useState<string[]>([]);

  const normalized = () => {
    const r = validateApiSettings({ baseUrl, model, apiKey });
    if (!r.normalized) setMsg(r.issues.find((i) => i.severity === 'error')?.message ?? '설정을 확인해 주세요.');
    return r.normalized;
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const n = normalized();
    if (!n) return;
    onSave(n);
    setBaseUrl(n.baseUrl);
    setMsg('저장했습니다. API 키는 저장하지 않고 이 화면을 닫으면 사라집니다.');
  };
  const check = async () => {
    const n = normalized();
    if (!n) return;
    setChecking(true);
    setMsg(null);
    try {
      const r: ConnectionCheck = await createOpenAiClient(createApiClientConfig(n, config.api, config.apiProfiles, { serverProfile: profile })).checkConnection();
      setModels(r.models.slice(0, 50));
      setMsg(r.ok ? (r.modelFound ? '연결되었습니다.' : '연결되었지만 입력한 모델명을 서버에서 찾지 못했습니다.') : (r.error?.message ?? '연결하지 못했습니다.'));
    } catch (e2) {
      setMsg(e2 instanceof Error ? e2.message : '연결 확인 중 오류가 발생했습니다.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <details className="mvp-conn">
      <summary>AI 연결 설정</summary>
      <form onSubmit={save}>
        <label>서버 주소<input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://… (/v1 자동 보정)" autoComplete="off" /></label>
        <label>서버 종류
          <select value={profile} onChange={(e) => onProfile(e.target.value as ServerProfile)}>
            <option value="vllm">vLLM</option>
            <option value="openai-compatible">일반 OpenAI 호환 (Ollama 등)</option>
          </select>
        </label>
        <label>모델명<input value={model} onChange={(e) => setModel(e.target.value)} list="mvp-models" autoComplete="off" /></label>
        <datalist id="mvp-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        <div className="row">
          <button type="button" onClick={() => { setBaseUrl(OLLAMA_URL); onProfile('openai-compatible'); setMsg('로컬 Ollama 주소를 채웠습니다. 모델명을 입력(또는 연결 확인 후 목록에서 선택)하고 저장하세요.'); }}>Ollama 기본값 채우기</button>
        </div>
        <label>API 키(선택)<input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" /></label>
        <label className="inline"><input type="checkbox" checked={aiOn} onChange={(e) => onAiOn(e.target.checked)} /> AI 모드 사용(끄면 기본 모드)</label>
        <div className="row">
          <button type="submit">저장</button>
          <button type="button" onClick={() => void check()} disabled={checking}>{checking ? '확인 중…' : '연결 확인'}</button>
        </div>
        {msg ? <p className="muted" role="status">{msg}</p> : null}
        <p className="muted">서버가 없으면 기본 모드(규칙 기반)로 동작합니다. 답변이 서버로 전송되는 것은 대화 내용과 제품·증상 자료입니다.</p>
      </form>
    </details>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root 요소를 찾을 수 없습니다.');
createRoot(root).render(
  <StrictMode>
    <Chat />
  </StrictMode>,
);
