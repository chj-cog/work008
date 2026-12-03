/**
 * 개발 전용 브라우저 API 점검 하니스. 프로덕션 번들에 포함되지 않는다.
 * 주소·키는 입력란에만 두고(메모리) 저장·전송(대상 서버 외)·출력하지 않는다. 결과에는 주소·키를 쓰지 않는다.
 * 열기: npm run dev → http://localhost:5173/dev/api-check.html
 * 브라우저에서만 확인되는 것: CORS, ngrok 경고(헤더 적용), fetch 스트리밍, AbortController.
 */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, createApiClientConfig, createOpenAiClient } from '../src/api';
import { loadConfig } from '../src/config';

interface Row {
  name: string;
  status: 'PASS' | 'FAIL' | '미적용';
  detail: string;
}
const cfg = loadConfig();
const errText = (e: unknown) => (e instanceof ApiError ? `${e.code}${e.status ? `(${e.status})` : ''}: ${e.message}` : String(e));

function App() {
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [model, setModel] = useState(cfg.api.defaultModel);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [practice, setPractice] = useState(false);

  async function run() {
    setBusy(true);
    const out: Row[] = [];
    const addStatus = (name: string, status: Row['status'], detail: string) => {
      out.push({ name, status, detail });
      setRows([...out]);
      (window as unknown as { __apiCheck: Row[] }).__apiCheck = [...out];
    };
    const add = (name: string, ok: boolean, detail: string) => addStatus(name, ok ? 'PASS' : 'FAIL', detail);
    try {
      const mk = (apiKey: string, m = model) => createOpenAiClient(createApiClientConfig({ baseUrl: url, model: m, apiKey }, cfg.api, cfg.apiProfiles));
      const noKey = await mk('').checkConnection();
      if (noKey.error?.code === 'auth') {
        add('접근 제어(키 없이 거부)', true, '키 없는 요청이 거부됨');
      } else if (noKey.error !== null && noKey.error.code !== 'not_found') {
        add('접근 제어 판단', false, `서버에 도달하지 못해 인증 여부를 판단할 수 없음: ${errText(noKey.error)}`);
        return;
      } else if (!practice) {
        add('접근 제어(키 없이 거부)', false, noKey.error ? errText(noKey.error) : '키 없이 성공(인증 없음) — 강의용 서버면 실습 모드를 선택하세요');
        return;
      } else {
        addStatus('접근 제어', '미적용', '서버가 인증을 요구하지 않음 (성공 아님). 공개 서비스에는 인증이 필요합니다.');
      }
      const client = mk(key === '' && practice ? 'local' : key);
      const conn = await client.checkConnection();
      add('연결·모델(브라우저 CORS 포함)', conn.ok, conn.error ? errText(conn.error) : `${conn.models.length}개, ${Math.round(conn.metrics.totalMs)}ms`);
      if (!conn.ok) return;
      const r = await client.complete([{ role: 'user', content: '한 문장으로 인사해 주세요.' }], { maxTokens: 64 });
      add('한국어 답변', /[가-힣]/.test(r.text), `finish=${r.metrics.finishReason ?? '미확인'}, ${Math.round(r.metrics.totalMs)}ms`);
      let n = 0;
      const s = await client.streamChatResult([{ role: 'user', content: '1부터 5까지 세어 주세요.' }], { maxTokens: 128 }, () => n++);
      add('스트리밍(브라우저 fetch)', s.error === null && s.doneSeen && n > 1, `조각 ${n}, [DONE]=${s.doneSeen}, 첫 토큰 ${s.metrics.firstTokenMs === null ? '미확인' : Math.round(s.metrics.firstTokenMs)}ms`);
      const j = await client.completeJsonResult([{ role: 'user', content: 'JSON 객체만 출력: {"ok": true}' }], { maxTokens: 32 });
      add('JSON 응답', typeof j.value === 'object', `finish=${j.metrics.finishReason ?? '미확인'}`);
      const ac = new AbortController();
      let c = 0;
      const a = await client.streamChatResult([{ role: 'user', content: '긴 이야기를 길게 써 주세요.' }], { maxTokens: 512, signal: ac.signal }, () => {
        if (++c === 3) ac.abort();
      });
      add('취소(AbortController)', a.error?.code === 'aborted' && a.text.length > 0, `보존 ${a.text.length}자 (서버 중단은 미확인)`);
    } catch (e) {
      add('실행 오류', false, errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={{ fontFamily: 'sans-serif', maxWidth: 640, margin: '2rem auto' }}>
      <h1>API 점검 (개발 전용)</h1>
      <p>주소·키는 이 페이지 메모리에만 있으며 저장되지 않습니다.</p>
      <label>
        API 주소 <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://<NGROK_URL>/v1" autoComplete="off" style={{ width: '100%' }} />
      </label>
      <label>
        API 키 <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" style={{ width: '100%' }} />
      </label>
      <label>
        모델명 <input value={model} onChange={(e) => setModel(e.target.value)} autoComplete="off" style={{ width: '100%' }} />
      </label>
      <label style={{ display: 'block', margin: '0.5rem 0' }}>
        <input type="checkbox" checked={practice} onChange={(e) => setPractice(e.target.checked)} /> 실습 모드 (인증 없는 강의용 서버 전용, 키는 local 사용)
      </label>
      {practice ? <p role="alert">⚠ 보안 경고: 인증 없는 서버는 URL을 아는 누구나 호출할 수 있습니다. 강의용 임시 환경으로만 사용하세요. 인증 항목은 미적용으로 기록됩니다.</p> : null}
      <button onClick={() => void run()} disabled={busy || url.trim() === ''}>
        {busy ? '실행 중…' : '점검 실행'}
      </button>
      <ul>
        {rows.map((r) => (
          <li key={r.name}>
            {r.status} {r.name} — {r.detail}
          </li>
        ))}
      </ul>
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
