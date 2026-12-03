/**
 * 답변 생성(RAG) 테스트 전용 가상 데이터. 제조사 testco의 가상 제품이며 실제 LG·삼성 제품·자료와 무관하다.
 * retrieval-dataset 위에 TC-500(인젝션·중복·긴 근거)과 청크 없는 TC-600을 더한다. 운영 데이터·번들에 포함되지 않는다.
 */
import { ApiError, createOpenAiClient, type ChatClient } from '../../src/api';
import { loadConfig, type PromptConfig } from '../../src/config';
import { RetrievalService, type RetrievalResult, type RetrievedChunk, type RetrievalStatus } from '../../src/retrieval';
import { RagService, type RagServiceDeps, type RetrievalSearcher } from '../../src/generation';
import type { Chunk, VectorStore } from '../../src/types';
import { buildFakeStore, embeddingConfig, fakeEmbedder } from './fake-embedder';
import { RAG_CHUNKS, RAG_PRODUCTS } from './rag-dataset';
import { RP } from './retrieval-dataset';
import { FAKE_KEY, mockFetch, sseData, sseResponse, testConfig, type Handler, type RecordedCall } from './mockFetch';

export { GP, INJECTION_TEXT, LONG_TEXT, RAG_CHUNKS, RAG_PRODUCTS } from './rag-dataset';

let store: VectorStore | null = null;
export async function ragStore(): Promise<VectorStore> {
  store ??= await buildFakeStore(RAG_CHUNKS);
  return store;
}

export function promptConfig(over: Partial<PromptConfig> = {}): PromptConfig {
  return { ...loadConfig().prompt, ...over };
}

/** 실제 RetrievalService (가짜 결정적 임베딩) */
export async function realRetrieval(embedder = fakeEmbedder()): Promise<RetrievalService> {
  return new RetrievalService({
    dataset: { products: RAG_PRODUCTS, chunks: RAG_CHUNKS, vectors: await ragStore() },
    embedder,
    retrieval: loadConfig().retrieval,
    embedding: embeddingConfig,
  });
}

/** 지정한 상태·청크로 결과를 돌려주는 검색 스텁(검색 오류·근거 부족 등 특수 상황용). 호출 횟수를 센다. */
export function stubRetrieval(status: RetrievalStatus, chunkIds: string[], reason: RetrievalResult['reason'] = null, chunks: readonly Chunk[] = RAG_CHUNKS): RetrievalSearcher & { calls: number } {
  const byId = new Map(chunks.map((c) => [c.id, c]));
  const stub = {
    calls: 0,
    async search(productId: string, query: string): Promise<RetrievalResult> {
      stub.calls += 1;
      const results: RetrievedChunk[] = chunkIds.map((id, i) => {
        const c = byId.get(id) as Chunk;
        return {
          productId,
          chunkId: id,
          text: c.text,
          sourceUrl: c.sourceUrl,
          docTitle: c.docTitle,
          section: c.section,
          page: null,
          errorCodes: c.errorCodes,
          rank: i + 1,
          rrfScore: 1 / (60 + i + 1),
          vector: { score: 0.9 - i * 0.01, rank: i + 1 },
          bm25: null,
        };
      });
      void query;
      return {
        status,
        reason,
        message: `stub:${status}`,
        mode: 'hybrid',
        productId,
        results,
        warnings: status === 'weak_evidence' ? [{ code: 'NO_VECTOR_SUPPORT', message: 'stub' }] : [],
        diagnostics: {
          candidateCount: results.length,
          excludedNotUsable: 0,
          queryErrorCodes: [],
          errorCodeMatchIds: [],
          vectorBelowThreshold: [],
          invalidVectors: [],
          metaProblems: [],
          embeddingErrorCode: null,
          timingsMs: { total: 0, filter: 0, embed: 0, vector: 0, bm25: 0, fuse: 0 },
        },
        elapsedMs: 0,
      };
    },
  };
  return stub;
}

/** 모델 응답을 3글자 단위 SSE 조각으로 흘려보낸다. */
export function modelStream(text: string, opts: { finish?: string; end?: 'close' | 'hang' | 'error'; dropDone?: boolean; chunkSize?: number } = {}): Response {
  const size = opts.chunkSize ?? 3;
  const events: string[] = [];
  const chars = [...text];
  for (let i = 0; i < chars.length; i += size) {
    events.push(sseData({ model: 'test-model', choices: [{ index: 0, delta: { content: chars.slice(i, i + size).join('') }, finish_reason: null }] }));
  }
  if (opts.end !== 'hang' && opts.end !== 'error') {
    events.push(sseData({ model: 'test-model', choices: [{ index: 0, delta: {}, finish_reason: opts.finish ?? 'stop' }] }));
    if (!opts.dropDone) events.push('data: [DONE]\n\n');
  }
  return sseResponse(events, { end: opts.end ?? 'close' });
}

export interface Harness {
  service: RagService;
  calls: RecordedCall[];
  retrieval: RetrievalSearcher;
  client: ChatClient;
}

/** 실제 OpenAiCompatibleClient + mock fetch로 RagService를 만든다. */
export async function harness(
  handler: Handler,
  o: { retrieval?: RetrievalSearcher; prompt?: Partial<PromptConfig>; deps?: Partial<RagServiceDeps>; timeoutMs?: number } = {},
): Promise<Harness> {
  const m = mockFetch(handler);
  const client = createOpenAiClient(testConfig({ fetch: m.fetch, ...(o.timeoutMs ? { timeoutMs: { generate: o.timeoutMs } } : {}) }));
  const retrieval = o.retrieval ?? (await realRetrieval());
  const service = new RagService({
    products: RAG_PRODUCTS,
    chunks: RAG_CHUNKS,
    retrieval,
    client,
    prompt: promptConfig(o.prompt),
    retrievalConfig: loadConfig().retrieval,
    modelName: 'test-model',
    ...o.deps,
  });
  return { service, calls: m.calls, retrieval, client };
}

export { ApiError, FAKE_KEY, RP };
