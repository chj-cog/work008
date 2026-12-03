import { useState } from 'react';
import { validateApiSettings } from '../api/settings';
import type { ConnectionCheck } from '../api';
import type { EmbedderBrief } from '../chat/stateMessages';
import type { ApiSettings, ValidationIssue } from '../types';

export interface SettingsPageProps {
  initial: ApiSettings;
  /** 저장 성공 여부를 반환한다. */
  onSave: (settings: ApiSettings) => boolean;
  onBack: () => void;
  /** 연결 확인(/models 조회). 없으면 버튼을 표시하지 않는다. */
  onCheckConnection?: (settings: ApiSettings) => Promise<ConnectionCheck>;
  /** 검색 모델(임베딩) 상태. 없으면 표시하지 않는다. */
  embedder?: (EmbedderBrief & { cacheAvailable: boolean | null }) | null;
  onRetryDownload?: () => void;
  /** 등록 제품·대화·피드백 전체 삭제 */
  onResetData?: () => Promise<void>;
  /** 영구 저장소를 쓸 수 없을 때의 안내 */
  storageNotice?: string | null;
}

type CheckView = { kind: 'idle' } | { kind: 'checking' } | { kind: 'done'; result: ConnectionCheck };

export function SettingsPage({ initial, onSave, onBack, onCheckConnection, embedder, onRetryDownload, onResetData, storageNotice }: SettingsPageProps) {
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [model, setModel] = useState(initial.model);
  const [apiKey, setApiKey] = useState(initial.apiKey);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [check, setCheck] = useState<CheckView>({ kind: 'idle' });
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const result = validateApiSettings({ baseUrl, model, apiKey });
    setIssues(result.issues);
    if (!result.normalized) {
      setMessage(null);
      return;
    }
    const saved = onSave(result.normalized);
    setBaseUrl(result.normalized.baseUrl);
    setMessage(saved ? '설정을 저장했습니다.' : '브라우저 저장소를 사용할 수 없어 이 세션에서만 적용됩니다.');
  };

  const runCheck = async () => {
    const result = validateApiSettings({ baseUrl, model, apiKey });
    setIssues(result.issues);
    if (!result.normalized || !onCheckConnection) return;
    setCheck({ kind: 'checking' });
    try {
      setCheck({ kind: 'done', result: await onCheckConnection(result.normalized) });
    } catch {
      setCheck({ kind: 'idle' });
      setMessage('연결 확인 중 예기치 않은 오류가 발생했습니다.');
    }
  };

  const done = check.kind === 'done' ? check.result : null;
  return (
    <main className="page settings">
      <h1>설정</h1>
      <section className="notice" aria-labelledby="send-notice">
        <h2 id="send-notice">외부 서버로 전송되는 정보</h2>
        <p>
          질문을 보내면 <strong>질문 내용, 답변에 필요한 매뉴얼 근거 발췌, 이전 대화 내용</strong>이 위에 입력한 AI 서버(외부 LLM 서버)로 전송됩니다. 개인정보·민감한 정보는 입력하지 마세요.
        </p>
        <p className="muted">
          인증 없이 열어 둔 연습용 서버는 보안이 보장되지 않으며 공개 서비스용이 아닙니다. 공개 배포에서는 인증이 적용된 서버를 사용해야 합니다.
        </p>
      </section>
      <form onSubmit={submit}>
        <label>
          API 주소 (Base URL)
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://<NGROK_URL>/v1" autoComplete="off" />
        </label>
        <label>
          모델명
          <input value={model} onChange={(e) => setModel(e.target.value)} autoComplete="off" list={done?.models.length ? 'model-options' : undefined} />
        </label>
        {done?.models.length ? (
          <datalist id="model-options">
            {done.models.map((m) => <option key={m} value={m} />)}
          </datalist>
        ) : null}
        <label>
          API 키 (선택)
          <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
        </label>
        <p className="muted">
          API 키는 메모리에만 보관되어 저장되지 않으며, 새로고침하거나 탭을 닫으면 다시 입력해야 합니다. 주소와 모델명만 이 브라우저에 저장됩니다.
          {apiKey.trim().length === 0 ? ' 현재 키 없이 연결합니다(인증 없는 연습용 서버).' : ''}
        </p>
        {issues.length > 0 ? (
          <ul role="alert" className="issues">
            {issues.map((i) => (
              <li key={`${i.code}-${i.path}`} className={`issue-${i.severity}`}>
                {i.message}
              </li>
            ))}
          </ul>
        ) : null}
        {message ? <p role="status">{message}</p> : null}
        <div className="actions">
          <button type="submit">저장</button>
          {onCheckConnection ? (
            <button type="button" onClick={() => void runCheck()} disabled={check.kind === 'checking'}>
              {check.kind === 'checking' ? '확인 중…' : '연결 확인'}
            </button>
          ) : null}
          <button type="button" onClick={onBack}>돌아가기</button>
        </div>
      </form>

      {done ? (
        <section aria-labelledby="check-title" className="check-result">
          <h2 id="check-title">연결 상태</h2>
          {done.ok ? (
            <p role="status" data-check="ok">
              연결됨{done.modelFound === false ? ' — 그러나 입력한 모델이 서버 목록에 없습니다.' : done.modelFound ? ' — 모델 확인됨' : ''} (모델 {done.models.length}개)
            </p>
          ) : (
            <p role="alert" data-check="fail">
              연결하지 못했습니다{done.error ? `: ${done.error.message}` : ''}
              {done.error?.hint ? ` (${done.error.hint})` : ''}
            </p>
          )}
        </section>
      ) : null}

      {embedder ? (
        <section aria-labelledby="embed-title">
          <h2 id="embed-title">검색 모델</h2>
          <p role="status" data-embedder={embedder.status}>
            {embedder.status === 'ready' ? '준비됨' : embedder.status === 'downloading' ? '내려받는 중' : embedder.status === 'loading' ? '불러오는 중' : embedder.status === 'error' ? '내려받기 실패' : '아직 사용하지 않음(첫 질문 때 내려받습니다)'}
            {embedder.cacheAvailable === false ? ' · 브라우저 캐시를 사용할 수 없어 매번 내려받을 수 있습니다.' : ''}
          </p>
          {embedder.status === 'error' && onRetryDownload ? <button type="button" onClick={onRetryDownload}>다시 시도</button> : null}
        </section>
      ) : null}

      {onResetData ? (
        <section aria-labelledby="reset-title">
          <h2 id="reset-title">내 데이터</h2>
          <p className="muted">등록한 제품, 대화 기록, 피드백이 이 브라우저에 저장됩니다. {storageNotice ?? ''}</p>
          {confirmReset ? (
            <p>
              등록 제품·대화·피드백을 모두 삭제합니다. 되돌릴 수 없습니다.{' '}
              <button type="button" className="danger" onClick={() => void onResetData().then(() => { setResetMsg('삭제했습니다.'); setConfirmReset(false); }).catch(() => { setResetMsg('삭제하지 못했습니다. 다시 시도해 주세요.'); setConfirmReset(false); })}>모두 삭제</button>{' '}
              <button type="button" onClick={() => setConfirmReset(false)}>취소</button>
            </p>
          ) : (
            <button type="button" onClick={() => setConfirmReset(true)}>내 데이터 모두 삭제</button>
          )}
          {resetMsg ? <p role="status">{resetMsg}</p> : null}
        </section>
      ) : null}
    </main>
  );
}
