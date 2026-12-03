/**
 * ONNX Runtime(WASM) 기반 ModelRunner. Node 스크립트와 브라우저가 같은 코드를 쓴다.
 * 이 파일은 onnxruntime-web을 정적으로 가져오므로 브라우저에서는 동적 import로만 로드해야 한다
 * (첫 화면에서 모델·런타임을 받지 않기 위함).
 */
import * as ort from 'onnxruntime-web/wasm';
import type { EmbeddingConfig } from './config';
import type { ModelRunner } from './engine';

export interface OrtRunner extends ModelRunner {
  dispose(): Promise<void>;
}

export interface CreateOrtRunnerOptions {
  config: EmbeddingConfig;
  /** onnx 그래프 파일 바이트 */
  model: Uint8Array;
  /** 외부 가중치(.onnx_data) 바이트 */
  data: Uint8Array;
  /** 브라우저에서 wasm 파일 위치를 지정하는 등 환경별 설정 */
  configureEnv?: (env: typeof ort.env) => void;
}

export async function createOrtRunner(opts: CreateOrtRunnerOptions): Promise<OrtRunner> {
  const { config } = opts;
  ort.env.wasm.numThreads = config.runtime.numThreads;
  opts.configureEnv?.(ort.env);

  const session = await ort.InferenceSession.create(opts.model, {
    executionProviders: [config.runtime.provider],
    externalData: [{ path: config.files.onnxData.externalDataName, data: opts.data }],
  });

  for (const name of ['input_ids', 'attention_mask']) {
    if (!session.inputNames.includes(name)) throw new Error(`모델 입력 '${name}'이(가) 없습니다: ${session.inputNames.join(', ')}`);
  }

  return {
    async run(input, want) {
      const len = input.ids.length;
      const feeds = {
        input_ids: new ort.Tensor('int64', BigInt64Array.from(input.ids, BigInt), [1, len]),
        attention_mask: new ort.Tensor('int64', BigInt64Array.from(input.attentionMask, BigInt), [1, len]),
      };
      const out = await session.run(feeds, [want]);
      const tensor = out[want];
      if (!tensor) throw new Error(`모델 출력 '${want}'이(가) 없습니다.`);
      const data = tensor.data as Float32Array;
      if (want === 'sentence_embedding') return { sentenceEmbedding: data };
      const dims = tensor.dims;
      return { lastHiddenState: { data, seqLen: Number(dims[1]), dim: Number(dims[2]) } };
    },
    async dispose() {
      await session.release();
    },
  };
}
