/**
 * 앱의 ask 함수 팩토리: 기존 RagService를 그대로 사용한다(RAG·임베딩·API·필수 조건 검증 로직을 여기서 다시 만들지 않는다).
 * 개발 하니스는 clientFactory와 embedder만 바꿔 같은 경로를 쓴다.
 */
import { createApiClientConfig, createOpenAiClient, type ChatClient } from '../api';
import type { AppConfig } from '../config';
import type { AppRuntimeConfig } from '../config/appRuntime';
import { appPromptConfig } from '../config/appRuntime';
import { loadEmbeddingConfig } from '../embedding/config';
import { RagService } from '../generation';
import { citationSpecOf, getPromptTemplate } from '../prompts';
import { RetrievalService, type Eligibility, type QueryEmbedder } from '../retrieval';
import type { LoadedDataset } from '../data/loader';
import type { ApiSettings } from '../types';
import type { AskFn, ChatRuntimeInfo } from './controller';

export interface AskFactoryDeps {
  dataset: Pick<LoadedDataset, 'products' | 'chunks' | 'vectors'>;
  embedder: QueryEmbedder;
  config: AppConfig;
  runtime: AppRuntimeConfig;
  /** 기본: 설정으로 OpenAI 호환 클라이언트 생성. 개발 하니스에서 가짜 클라이언트로 교체 */
  clientFactory?: (settings: ApiSettings) => Pick<ChatClient, 'streamChatResult'>;
  /** 개발 하니스 전용 검색 자격(기본 public). 운영 앱은 전달하지 않는다. */
  eligibility?: Eligibility;
}

export function runtimeInfo(runtime: AppRuntimeConfig): ChatRuntimeInfo {
  const tpl = getPromptTemplate(runtime.promptVersion);
  return { promptVersion: runtime.promptVersion, evidencePolicy: runtime.evidencePolicy, citationSpec: tpl ? citationSpecOf(tpl) : 'legacy' };
}

/** 설정(주소·모델·키)으로 ask 함수를 만든다. 키는 클라이언트 설정에만 전달되고 저장되지 않는다. */
export function createAskFactory(deps: AskFactoryDeps): (settings: ApiSettings) => AskFn {
  const retrieval = new RetrievalService({ dataset: deps.dataset, embedder: deps.embedder, retrieval: deps.config.retrieval, embedding: loadEmbeddingConfig(), eligibility: deps.eligibility });
  const prompt = appPromptConfig(deps.config.prompt, deps.runtime);
  return (settings) => {
    const client = deps.clientFactory ? deps.clientFactory(settings) : createOpenAiClient(createApiClientConfig(settings, deps.config.api, deps.config.apiProfiles));
    const service = new RagService({
      products: deps.dataset.products,
      chunks: deps.dataset.chunks,
      retrieval,
      client,
      prompt,
      retrievalConfig: deps.config.retrieval,
      conditionPolicy: deps.runtime.conditionPolicy,
      modelName: settings.model,
      eligibility: deps.eligibility,
    });
    return (request, handlers) => service.ask(request, handlers);
  };
}
