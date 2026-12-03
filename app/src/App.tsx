import { useEffect, useMemo, useState } from 'react';
import { createApiClientConfig, createOpenAiClient } from './api';
import { createDefaultApiSettings } from './api/settings';
import { createAskFactory, runtimeInfo } from './chat/ragFactory';
import { LlmJudge, createJudgeClients, type EvidenceLookup } from './evaluation';
import { loadConfig } from './config';
import { loadAppRuntime } from './config/appRuntime';
import { loadDataset, type LoadResult } from './data/loader';
import { getEmbedder } from './embedding/browser';
import { createLocalSettingsStore, openAppStorage, type AppStorage, type SettingsStore, type StorageLike } from './storage';
import type { ApiSettings } from './types';
import { ChatApp } from './ui/chat/ChatApp';

const config = loadConfig();
const runtime = loadAppRuntime();

/** localStorage 접근이 막힌 환경(사생활 보호 모드 등)에서는 메모리 저장소로 대체한다. */
function pickStorage(): StorageLike {
  try {
    const s = window.localStorage;
    s.getItem('manual-ai.probe');
    return s;
  } catch {
    const mem = new Map<string, string>();
    return {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, v),
      removeItem: (k) => void mem.delete(k),
    };
  }
}

export default function App() {
  const [store] = useState<SettingsStore>(() => createLocalSettingsStore(pickStorage()));
  const [settings] = useState<ApiSettings>(() => store.load() ?? createDefaultApiSettings(config.api));
  const [load, setLoad] = useState<LoadResult | null>(null);
  const [storage, setStorage] = useState<AppStorage | null>(null);
  const embedder = useMemo(() => getEmbedder(), []);

  useEffect(() => {
    let cancelled = false;
    void loadDataset({
      baseUrl: `${import.meta.env.BASE_URL}${config.data.dataBasePath}`,
      validation: { allowedManufacturers: config.data.allowedManufacturers, allowedCategories: config.data.allowedCategories },
    }).then((r) => {
      if (!cancelled) setLoad(r);
    });
    void openAppStorage().then((s) => {
      if (!cancelled) setStorage(s);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const dataset = load?.dataset ?? null;
  const createAsk = useMemo(
    () => (dataset ? createAskFactory({ dataset, embedder, config, runtime }) : () => () => Promise.reject(new Error('데이터가 준비되지 않았습니다.'))),
    [dataset, embedder],
  );
  const chunkText = useMemo(() => new Map((dataset?.chunks ?? []).map((c) => [c.id, c.text])), [dataset]);

  const evidenceOf = useMemo<EvidenceLookup>(() => {
    const chunks = new Map((dataset?.chunks ?? []).map((c) => [c.id, c]));
    const products = new Map((dataset?.products ?? []).map((p) => [p.id, p]));
    return (id) => {
      const c = chunks.get(id);
      if (!c) return null;
      return { chunkId: c.id, docTitle: c.docTitle, section: c.section, modelName: products.get(c.productIds[0] ?? '')?.modelName ?? '', text: c.text };
    };
  }, [dataset]);

  if (!storage) return <p className="page muted">불러오는 중…</p>;
  return (
    <ChatApp
      loadState={load ? load.state : 'loading'}
      products={dataset?.products ?? []}
      errorCount={load ? load.issues.filter((i) => i.severity === 'error').length : 0}
      chunkTextOf={(id) => chunkText.get(id) ?? null}
      storage={storage}
      createAsk={createAsk}
      runtime={runtimeInfo(runtime)}
      initialSettings={settings}
      saveSettings={(s) => store.save(s)}
      checkConnection={(s) => createOpenAiClient(createApiClientConfig(s, config.api, config.apiProfiles)).checkConnection()}
      embedder={embedder}
      maxQuestionChars={config.prompt.maxQuestionChars}
      demoHref={`${import.meta.env.BASE_URL}demo/demo.html`}
      evaluation={{
        evidenceOf,
        // Judge는 현재 API 설정(주소·모델·키는 메모리)을 그대로 사용한다. 생성 모델과 같은 모델이므로 평가 편향(same_model)이 기록된다.
        judge: (s) => {
          try {
            return new LlmJudge({ ...createJudgeClients(s, config.api, config.apiProfiles), judgeModel: s.model });
          } catch {
            return null;
          }
        },
      }}
    />
  );
}
