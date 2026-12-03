/**
 * 채팅 컨트롤러 테스트 환경: 실제 RagService·RetrievalService(가상 데이터 + 가상 임베더) + 스크립트 LLM 클라이언트 + 메모리 저장소.
 * 실제 LLM·모델·네트워크는 사용하지 않는다.
 */
import { ApiError, type ChatClient, type StreamResult } from '../../src/api';
import { createAskFactory, runtimeInfo } from '../../src/chat/ragFactory';
import { ChatController } from '../../src/chat/controller';
import { loadConfig } from '../../src/config';
import { loadAppRuntime } from '../../src/config/appRuntime';
import { createAppStorage, createMemoryDb, type AppStorage } from '../../src/storage';
import type { LlmMessage } from '../../src/api';
import { buildFakeStore, fakeEmbedder } from './fake-embedder';
import { RAG_CHUNKS, RAG_PRODUCTS } from './rag-dataset';

export const FAKE_API_KEY = 'FAKE-KEY-0123456789';
export const RESTRICTED_GENERATED = '잠시 기다렸다가 사용하시면 됩니다.';
export const COMPLIANT = '전원을 끄고 30분간 식힌 뒤 다시 사용하십시오.';

export interface ScriptCtx {
  question: string;
  prompt: string;
  signal: AbortSignal | undefined;
  onText: (s: string) => void;
}
export type Script = (ctx: ScriptCtx) => Promise<Partial<StreamResult> & { text: string }>;

const metrics = { totalMs: 1, firstTokenMs: 1, status: 200, model: 'mock', finishReason: 'stop', usage: null };
const ids = RAG_CHUNKS.map((c) => c.id);

/** 기본 스크립트: 프롬프트의 첫 근거 ID를 인용해 답한다. R4 근거가 있으면 준수 답변(질문에 [위반]이 있으면 조건 누락 답변). */
export const defaultScript: Script = async ({ question, prompt, onText }) => {
  const id = ids.find((x) => prompt.includes(x));
  let text: string;
  if (prompt.includes('r200-zz9q4')) text = question.includes('[위반]') ? `[응답유형: answered]\n${RESTRICTED_GENERATED} [근거:r200-zz9q4]` : `[응답유형: answered]\n${COMPLIANT} [근거:r200-zz9q4]`;
  else if (!id) text = '[응답유형: no_evidence]\n자료에서 확인되지 않습니다.';
  else text = `[응답유형: answered]\n답변 본문입니다. [근거:${id}]${question.includes('[잘못된출처]') ? ' [근거:nonexistent-id]' : ''}`;
  for (let i = 0; i < text.length; i += 8) onText(text.slice(i, i + 8));
  return { text };
};

export interface Env {
  controller: ChatController;
  /** 컨트롤러와 같은 ask(평가 테스트에서 GenerationResult를 직접 얻을 때 사용) */
  ask: ReturnType<ReturnType<typeof createAskFactory>>;
  storage: AppStorage;
  db: ReturnType<typeof createMemoryDb>;
  calls: { question: string; prompt: string; history: number }[];
  setScript(s: Script): void;
}

export async function makeEnv(opts: { script?: Script; db?: ReturnType<typeof createMemoryDb>; storage?: AppStorage; dataOrigin?: 'fixture' | 'operational' } = {}): Promise<Env> {
  const db = opts.db ?? createMemoryDb();
  const storage = opts.storage ?? createAppStorage(db);
  const vectors = await buildFakeStore(RAG_CHUNKS);
  let script = opts.script ?? defaultScript;
  const calls: Env['calls'] = [];
  const client: Pick<ChatClient, 'streamChatResult'> = {
    async streamChatResult(messages: LlmMessage[], options, onText): Promise<StreamResult> {
      const prompt = messages.map((m) => m.content).join('\n');
      const question = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      calls.push({ question, prompt, history: messages.filter((m) => m.role !== 'system').length - 1 });
      const base: StreamResult = { text: '', reasoning: '', completed: true, doneSeen: true, error: null, cancelledByClient: false, metrics };
      const r = await script({ question, prompt, signal: options?.signal, onText: (s) => onText?.(s) });
      return { ...base, ...r };
    },
  };
  const config = loadConfig();
  const runtime = loadAppRuntime();
  const createAsk = createAskFactory({ dataset: { products: RAG_PRODUCTS, chunks: RAG_CHUNKS, vectors }, embedder: fakeEmbedder(), config, runtime, clientFactory: () => client });
  const ask = createAsk({ baseUrl: 'https://example.invalid/v1', model: 'mock', apiKey: FAKE_API_KEY });
  const controller = new ChatController({ storage, ask, runtime: runtimeInfo(runtime), ...(opts.dataOrigin ? { dataOrigin: opts.dataOrigin } : {}) });
  return { controller, ask, storage, db, calls, setScript: (s) => void (script = s) };
}

export const apiError = (code: ConstructorParameters<typeof ApiError>[0], message: string) => new ApiError(code, message);
export { RAG_PRODUCTS, RAG_CHUNKS };
export const TC100 = 'testco-tc-100';
export const TC200 = 'testco-tc-200';
export const TC300 = 'testco-tc-300';
