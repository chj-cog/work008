import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ConnectionCheck } from '../../api';
import type { DataOrigin, EvidenceLookup, LlmJudge } from '../../evaluation';
import { isApiConfigured } from '../../api/settings';
import { ChatController, type AskFn, type ChatRuntimeInfo } from '../../chat/controller';
import { SCREEN_BANNERS, type Banner } from '../../chat/stateMessages';
import type { LoadState } from '../../data/loader';
import type { EmbedderLike } from '../../embedding/browser';
import { useEmbedderState } from '../../embedding/browser';
import { canAnswer, visibleProducts } from '../../products/catalog';
import { resolveRegistered } from '../../products/registry';
import type { AppStorage, RegisteredProduct } from '../../storage';
import type { ApiSettings, ChatMessage, Product, StoredSource } from '../../types';
import { HomePage } from '../HomePage';
import { SettingsPage } from '../SettingsPage';
import { EvalDashboard } from '../eval/EvalDashboard';
import { StatusBadge } from '../components/StatusBadge';
import { ChatPanel } from './ChatPanel';
import { EvidencePanel } from './EvidencePanel';
import { ProductPanel } from './ProductPanel';

export interface ChatAppProps {
  loadState: LoadState | 'loading';
  products: Product[];
  errorCount: number;
  chunkTextOf: (chunkId: string) => string | null;
  storage: AppStorage;
  createAsk: (settings: ApiSettings) => AskFn;
  runtime: ChatRuntimeInfo;
  initialSettings: ApiSettings;
  /** 주소·모델만 저장한다(키는 저장하지 않는다). 저장 성공 여부 반환 */
  saveSettings: (settings: ApiSettings) => boolean;
  checkConnection?: (settings: ApiSettings) => Promise<ConnectionCheck>;
  embedder: EmbedderLike;
  maxQuestionChars: number;
  /** 개발 하니스에서만 전달: 가상 데이터임을 화면에 표시한다 */
  devBanner?: string;
  /** 운영 데이터가 없을 때 안내 화면에 보일 가상 데이터 데모 링크 */
  demoHref?: string;
  /** 평가 화면. 없으면 평가 메뉴를 숨긴다. judge는 현재 API 설정으로 Judge를 만든다(설정 전이면 null) */
  /** 평가 레코드의 데이터 구분(개발 하니스는 fixture). 기본 operational */
  dataOrigin?: DataOrigin;
  evaluation?: { judge?: (settings: ApiSettings) => Pick<LlmJudge, 'judge'> | null; evidenceOf: EvidenceLookup; defaultOrigin?: DataOrigin; notice?: string };
}

const NOT_READY: AskFn = () => Promise.reject(new Error('API가 설정되지 않았습니다.'));

export function ChatApp(props: ChatAppProps) {
  const { storage, products, embedder } = props;
  const [settings, setSettings] = useState(props.initialSettings);
  const [page, setPage] = useState<'chat' | 'settings' | 'eval'>('chat');
  const [sidebar, setSidebar] = useState(false);
  const [registered, setRegistered] = useState<RegisteredProduct[]>([]);
  const [booted, setBooted] = useState(false);
  const [evidenceRaw, setEvidence] = useState<{ scope: string; message: ChatMessage; source: StoredSource } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ask는 항상 최신 설정으로 만든 함수를 호출한다. API 키는 이 컴포넌트 상태(메모리)에만 있다.
  const { loadState, createAsk } = props;
  const currentAsk = useMemo(() => (isApiConfigured(settings) && loadState === 'ready' ? createAsk(settings) : null), [settings, loadState, createAsk]);
  const [controller] = useState(
    () =>
      new ChatController({
        storage,
        runtime: props.runtime,
        ask: NOT_READY,
        ...(props.dataOrigin ? { dataOrigin: props.dataOrigin } : {}),
      }),
  );
  useEffect(() => {
    controller.setAsk(currentAsk ?? NOT_READY);
  }, [controller, currentAsk]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const emb = useEmbedderState(embedder);

  useEffect(() => () => controller.dispose(), [controller]);

  useEffect(() => {
    let alive = true;
    void storage.products
      .list()
      .then((list) => {
        if (!alive) return;
        setRegistered(list);
        const first = resolveRegistered(list, products).find((e) => e.askable);
        if (first) void controller.selectProduct(first.productId);
      })
      .catch(() => alive && setError('등록한 제품을 불러오지 못했습니다.'))
      .finally(() => alive && setBooted(true));
    return () => {
      alive = false;
    };
    // 제품 데이터가 로드된 뒤 한 번만 초기 선택한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storage, props.loadState]);

  // 제품·대화가 바뀌면 이전 근거 상세는 보이지 않는다(범위가 다른 근거는 파생 값에서 제외).
  const scope = `${state.productId ?? ''}|${state.conversationId ?? ''}`;
  const evidence = evidenceRaw && evidenceRaw.scope === scope ? evidenceRaw : null;

  const entries = useMemo(() => resolveRegistered(registered, products), [registered, products]);
  const selected = entries.find((e) => e.productId === state.productId) ?? null;
  const exposed = visibleProducts(products);

  // 질문할 수 있는 제품이 하나도 노출되지 않으면 "데이터 준비 중" 화면(운영 기본 상태)
  if (props.loadState !== 'ready' || exposed.length === 0) {
    if (page === 'settings') {
      return <SettingsPage initial={settings} onSave={(s) => { setSettings(s); return props.saveSettings(s); }} onBack={() => setPage('chat')} onCheckConnection={props.checkConnection} />;
    }
    return (
      <>
        {props.loadState === 'ready' || props.loadState === 'empty' ? (
          <div className="banner banner-info prep" role="status" data-banner="no_supported_products">
            <strong>{SCREEN_BANNERS.no_supported_products.title}</strong>
            <span>{SCREEN_BANNERS.no_supported_products.detail}</span>
            {props.demoHref ? <a href={props.demoHref}>가상 데이터 데모 보기 (실제 제품·AI 답변 아님)</a> : null}
          </div>
        ) : null}
        <HomePage loadState={props.loadState} products={products} errorCount={props.errorCount} apiStatus="disconnected" apiConfigured={isApiConfigured(settings)} onOpenSettings={() => setPage('settings')} />
      </>
    );
  }

  if (page === 'eval' && props.evaluation) {
    const ev = props.evaluation;
    return (
      <EvalDashboard
        storage={storage}
        products={products}
        judge={isApiConfigured(settings) ? (ev.judge?.(settings) ?? null) : null}
        evidenceOf={ev.evidenceOf}
        {...(ev.defaultOrigin ? { defaultOrigin: ev.defaultOrigin } : {})}
        {...(ev.notice ? { notice: ev.notice } : {})}
        onBack={() => setPage('chat')}
      />
    );
  }

  if (page === 'settings') {
    return (
      <SettingsPage
        initial={settings}
        onSave={(s) => {
          setSettings(s);
          return props.saveSettings(s);
        }}
        onBack={() => setPage('chat')}
        onCheckConnection={props.checkConnection}
        embedder={{ status: emb.status, cacheAvailable: emb.cacheAvailable, loadedBytes: emb.progress.loadedBytes, totalBytes: emb.progress.totalBytes }}
        onRetryDownload={() => void embedder.retry()}
        storageNotice={storage.persistent ? null : storage.fallbackReason}
        onResetData={async () => {
          controller.newConversation();
          await storage.resetAll();
          setRegistered([]);
          await controller.selectProduct(null);
        }}
      />
    );
  }

  const blocked: Banner | null = !selected
    ? SCREEN_BANNERS.no_product_selected
    : !selected.product
      ? SCREEN_BANNERS.product_unavailable
      : !canAnswer(selected.product)
        ? selected.product.supportStatus === 'planned'
          ? SCREEN_BANNERS.planned_product
          : SCREEN_BANNERS.product_unavailable
        : !isApiConfigured(settings)
          ? SCREEN_BANNERS.api_not_set
          : null;

  const register = async (productId: string) => {
    try {
      await storage.products.add(productId);
      const list = await storage.products.list();
      setRegistered(list);
      setError(null);
      const p = products.find((x) => x.id === productId);
      if (p && canAnswer(p)) await controller.selectProduct(productId);
    } catch {
      setError('제품을 저장하지 못했습니다. 저장 공간을 확인해 주세요.');
    }
  };
  const remove = async (productId: string) => {
    try {
      if (state.productId === productId) await controller.selectProduct(null);
      await storage.products.remove(productId);
      setRegistered(await storage.products.list());
      setError(null);
    } catch {
      setError('제품을 삭제하지 못했습니다. 다시 시도해 주세요.');
    }
  };
  const onBannerAction = (a: NonNullable<Banner['action']>) => {
    if (a === 'open_settings') setPage('settings');
    else if (a === 'retry_download') void embedder.retry();
    else document.getElementById('question')?.focus();
  };
  const openSource = (message: ChatMessage, chunkId: string) => {
    const source = message.sources?.find((s) => s.chunkId === chunkId);
    if (source) setEvidence({ scope, message, source });
  };

  return (
    <div className={`shell${evidence ? ' with-evidence' : ''}`}>
      <header className="topbar">
        <button type="button" className="menu-btn" aria-expanded={sidebar} aria-controls="sidebar" onClick={() => setSidebar((s) => !s)}>☰ 메뉴</button>
        <strong>Manual AI</strong>
        {props.devBanner ? <span className="dev-banner" role="note">{props.devBanner}</span> : null}
        {props.evaluation ? <button type="button" onClick={() => setPage('eval')}>평가</button> : null}
        <button type="button" onClick={() => setPage('settings')}>설정</button>
      </header>
      <nav id="sidebar" className={sidebar ? 'sidebar open' : 'sidebar'} aria-label="제품과 대화">
        {!storage.persistent && storage.fallbackReason ? <p className="banner banner-warn" role="status">{storage.fallbackReason}</p> : null}
        {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
        <ProductPanel
          products={products}
          registeredRaw={registered}
          entries={entries}
          selectedId={state.productId}
          onSelect={(id) => { void controller.selectProduct(id); setSidebar(false); }}
          onRegister={(id) => void register(id)}
          onRemove={(id) => void remove(id)}
        />
        {state.productId ? (
          <section aria-labelledby="conv-title">
            <h2 id="conv-title">대화</h2>
            <button type="button" onClick={() => { controller.newConversation(); setSidebar(false); }}>새 대화</button>
            <ul className="conv-list">
              {state.conversations.map((c) => (
                <li key={c.id} className={c.id === state.conversationId ? 'selected' : ''}>
                  <button type="button" className="link-btn" onClick={() => { void controller.openConversation(c.id); setSidebar(false); }}>{c.title || '(제목 없음)'}</button>
                  {confirmDelete === c.id ? (
                    <span className="confirm">
                      <button type="button" className="danger" onClick={() => { void controller.deleteConversation(c.id); setConfirmDelete(null); }}>삭제</button>
                      <button type="button" onClick={() => setConfirmDelete(null)}>취소</button>
                    </span>
                  ) : (
                    <button type="button" aria-label={`대화 삭제: ${c.title ?? ''}`} onClick={() => setConfirmDelete(c.id)}>삭제</button>
                  )}
                </li>
              ))}
              {state.conversations.length === 0 ? <li className="muted">저장된 대화가 없습니다.</li> : null}
            </ul>
          </section>
        ) : null}
      </nav>
      <main className="chat-main">
        {!booted ? <p className="muted">불러오는 중…</p> : null}
        <div className="chat-head">
          <h1>{selected?.product?.displayName ?? '제품을 선택하세요'}</h1>
          {selected?.product ? <StatusBadge tone={canAnswer(selected.product) ? 'ok' : 'warn'}>{canAnswer(selected.product) ? '지원 중' : '지원 예정'}</StatusBadge> : null}
          {selected?.product ? <span className="muted">{selected.product.modelName}</span> : null}
        </div>
        <ChatPanel
          state={state}
          blocked={blocked}
          embedder={{ status: emb.status, loadedBytes: emb.progress.loadedBytes, totalBytes: emb.progress.totalBytes }}
          maxQuestionChars={props.maxQuestionChars}
          onSend={(q) => void controller.send(q)}
          onCancel={() => controller.cancel()}
          onOpenSource={openSource}
          onFeedback={(id, rating, extra) => void controller.saveFeedback(id, rating, extra)}
          onBannerAction={onBannerAction}
        />
      </main>
      {evidence ? <EvidencePanel source={evidence.source} chunkText={props.chunkTextOf(evidence.source.chunkId)} onClose={() => setEvidence(null)} /> : null}
    </div>
  );
}
