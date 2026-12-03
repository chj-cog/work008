/**
 * 브라우저 런타임(토크나이저 + ONNX Runtime WASM). BrowserEmbedder가 동적 import로만 불러온다.
 * wasm 파일은 Vite가 번들 자산으로 내보낸 URL을 사용한다(CDN 의존 없음).
 */
import { Tokenizer } from '@huggingface/tokenizers';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { createOrtRunner } from '../ort';
import type { BrowserRuntime } from './BrowserEmbedder';

export const browserRuntime: BrowserRuntime = {
  createTokenizer(tokenizerJson, tokenizerConfig) {
    return new Tokenizer(tokenizerJson as never, tokenizerConfig as never);
  },
  createRunner({ config, model, data }) {
    return createOrtRunner({
      config,
      model,
      data,
      configureEnv: (env) => {
        env.wasm.wasmPaths = { mjs: ortMjsUrl, wasm: ortWasmUrl };
        // 교차 출처 격리(COOP/COEP)가 없는 정적 호스팅(GitHub Pages)에서는 멀티스레드를 쓸 수 없다.
        env.wasm.proxy = false;
      },
    });
  },
};

export default browserRuntime;
