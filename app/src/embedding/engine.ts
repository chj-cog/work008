import {
  documentPrefix,
  queryPrefix,
  type EmbeddingConfig,
} from './config';
import {
  assertValidEmbedding,
  EmbeddingError,
  l2Normalize,
  meanPool,
} from './math';
import { tokenizeForEmbedding, type TokenizerLike } from './tokenize';
import type { DocumentInput, EmbeddingProvider, EmbeddingResult, EmbeddingSettings } from './index';

/** 모델 추론 결과. 사용하는 출력 한 가지만 채워도 된다. */
export interface RunnerOutput {
  sentenceEmbedding?: ArrayLike<number>;
  lastHiddenState?: { data: ArrayLike<number>; seqLen: number; dim: number };
}

/** 토큰 ID → 모델 출력. ONNX 구현(ort.ts)과 테스트용 mock이 이 인터페이스를 따른다. */
export interface ModelRunner {
  run(input: { ids: number[]; attentionMask: number[] }, want: 'sentence_embedding' | 'last_hidden_state'): Promise<RunnerOutput>;
}

export interface EmbeddingEngineDeps {
  config: EmbeddingConfig;
  tokenizer: TokenizerLike;
  runner: ModelRunner;
}

/**
 * 문서·질문 임베딩 공통 처리: 접두어 → 토큰화 → 길이 제한 → 추론 →
 * (출력 선택 | attention_mask 평균 풀링) → L2 정규화 → 차원·유한값·norm 검사.
 * 환경(Node/브라우저)에 의존하지 않으며 tokenizer와 runner만 주입받는다.
 */
export class EmbeddingEngine implements EmbeddingProvider {
  readonly settings: EmbeddingSettings;
  private readonly config: EmbeddingConfig;
  private readonly tokenizer: TokenizerLike;
  private readonly runner: ModelRunner;

  constructor(deps: EmbeddingEngineDeps) {
    this.config = deps.config;
    this.tokenizer = deps.tokenizer;
    this.runner = deps.runner;
    this.settings = {
      embeddingModel: deps.config.model.repo,
      dimension: deps.config.dimension,
      normalize: deps.config.normalize,
      prefixDoc: deps.config.prefixes.document,
      prefixQuery: deps.config.prefixes.query,
    };
  }

  embedQuery(text: string): Promise<number[]> {
    return this.embed(queryPrefix(this.config), text).then((r) => r.vector);
  }

  embedDocument(doc: DocumentInput): Promise<EmbeddingResult> {
    return this.embed(documentPrefix(this.config, doc.title), doc.text);
  }

  private async embed(prefix: string, text: string): Promise<EmbeddingResult> {
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new EmbeddingError('EMPTY_INPUT', '임베딩할 텍스트가 비어 있습니다.');
    }
    const tokens = tokenizeForEmbedding(this.tokenizer, prefix + text, this.config.maxTokens);

    const wantMean = this.config.output === 'mean_pooling';
    let out;
    try {
      out = await this.runner.run(
        { ids: tokens.ids, attentionMask: tokens.attentionMask },
        wantMean ? 'last_hidden_state' : 'sentence_embedding',
      );
    } catch (e) {
      throw new EmbeddingError('RUNTIME_FAILED', `모델 추론에 실패했습니다: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }

    let raw: ArrayLike<number>;
    if (wantMean) {
      if (!out.lastHiddenState) throw new EmbeddingError('INVALID_OUTPUT', 'last_hidden_state 출력이 없습니다.');
      const { data, seqLen, dim } = out.lastHiddenState;
      raw = meanPool(data, tokens.attentionMask, seqLen, dim);
    } else {
      if (!out.sentenceEmbedding) throw new EmbeddingError('INVALID_OUTPUT', 'sentence_embedding 출력이 없습니다.');
      raw = out.sentenceEmbedding;
    }
    const vector = this.config.normalize ? l2Normalize(raw) : Array.from(raw);
    assertValidEmbedding(vector, {
      dimension: this.config.dimension,
      normTolerance: this.config.verify.normTolerance,
      expectNormalized: this.config.normalize,
    });
    return { vector, tokenCount: tokens.ids.length, truncated: tokens.truncated };
  }
}
