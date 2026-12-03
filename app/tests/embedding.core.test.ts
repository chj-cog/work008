/** 임베딩 코어 단위 테스트 — mock만 사용(실제 모델 아님). 실제 모델 통합 테스트는 embedding.real.test.ts */
import { describe, expect, it } from 'vitest';
import { buildManifest } from '../src/data/manifestBuilder';
import { validateDataset } from '../src/data/validators/dataset';
import {
  buildVectorStore,
  checkEmbedding,
  checkMetaCompatibility,
  cosine,
  documentPrefix,
  EmbeddingEngine,
  EmbeddingError,
  l2Normalize,
  loadEmbeddingConfig,
  meanPool,
  metaFromConfig,
  modelFiles,
  queryPrefix,
  tokenizeForEmbedding,
  totalModelBytes,
  validateEmbeddingConfig,
  type EmbeddingConfig,
  type ModelRunner,
  type TokenizerLike,
} from '../src/embedding';
import embeddingJson from '../src/config/embedding.config.json';
import { buildFixture, FIXTURE_OPTIONS } from './fixtures/fake-dataset';

const config = loadEmbeddingConfig();
const DIM = config.dimension;

/** 글자 코드를 토큰 ID로 쓰는 가짜 토크나이저(BOS=2, EOS=1 추가). */
const fakeTokenizer: TokenizerLike & { seen: string[] } = {
  seen: [],
  encode(text) {
    this.seen.push(text);
    const ids = [2, ...Array.from(text, (ch) => ch.charCodeAt(0) % 1000), 1];
    return { ids, attention_mask: ids.map(() => 1) };
  },
};

/** 토큰 ID 합으로 결정되는 가짜 임베딩 (정규화 안 된 값을 돌려줘 엔진의 정규화를 검증). */
function fakeRunner(opts: { vector?: number[]; fail?: boolean } = {}): ModelRunner & { calls: number } {
  return {
    calls: 0,
    async run({ ids }) {
      this.calls += 1;
      if (opts.fail) throw new Error('boom');
      const v = opts.vector ?? Array.from({ length: DIM }, (_, i) => ((ids.reduce((a, b, k) => a + b * (k + 1), 0) + i) % 7) + 1);
      return { sentenceEmbedding: v };
    },
  };
}

describe('math', () => {
  it('l2Normalize는 단위 벡터를 만든다', () => {
    const v = l2Normalize([3, 4]);
    expect(v[0]).toBeCloseTo(0.6);
    expect(v[1]).toBeCloseTo(0.8);
  });
  it('영벡터·NaN은 정규화할 수 없다', () => {
    expect(() => l2Normalize([0, 0])).toThrow(EmbeddingError);
    expect(() => l2Normalize([1, Number.NaN])).toThrow(EmbeddingError);
  });
  it('meanPool은 attention_mask가 1인 토큰만 평균한다', () => {
    // seq 3, dim 2, 마지막 토큰은 패딩
    expect(meanPool([1, 2, 3, 4, 100, 100], [1, 1, 0], 3, 2)).toEqual([2, 3]);
  });
  it('meanPool은 크기 불일치와 전부 0인 마스크를 거부한다', () => {
    expect(() => meanPool([1, 2, 3], [1, 1], 2, 2)).toThrow(EmbeddingError);
    expect(() => meanPool([1, 2], [0], 1, 2)).toThrow(EmbeddingError);
  });
  it('cosine', () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosine([0, 0], [1, 0])).toBe(0);
    expect(() => cosine([1], [1, 2])).toThrow();
  });
  it('checkEmbedding은 차원·NaN·Inf·norm을 검사한다', () => {
    const o = { dimension: 2, normTolerance: 0.001, expectNormalized: true };
    expect(checkEmbedding([0.6, 0.8], o).ok).toBe(true);
    expect(checkEmbedding([1, 0, 0], o).ok).toBe(false);
    expect(checkEmbedding([Number.NaN, 1], o).problems.join()).toContain('NaN');
    expect(checkEmbedding([Number.POSITIVE_INFINITY, 1], o).ok).toBe(false);
    expect(checkEmbedding([2, 0], o).ok).toBe(false);
    expect(checkEmbedding([2, 0], { ...o, expectNormalized: false }).ok).toBe(true);
  });
});

describe('tokenizeForEmbedding', () => {
  it('최대 길이 이하이면 그대로 둔다', () => {
    const t = tokenizeForEmbedding(fakeTokenizer, 'abc', 10);
    expect(t).toMatchObject({ truncated: false, originalLength: 5 });
  });
  it('초과하면 앞부분을 남기고 마지막 EOS를 유지한다', () => {
    const t = tokenizeForEmbedding(fakeTokenizer, 'abcdefghij', 6);
    expect(t.truncated).toBe(true);
    expect(t.ids).toHaveLength(6);
    expect(t.ids[0]).toBe(2);
    expect(t.ids.at(-1)).toBe(1);
    expect(t.attentionMask.every((m) => m === 1)).toBe(true);
  });
  it('maxTokens가 2 미만이면 오류', () => {
    expect(() => tokenizeForEmbedding(fakeTokenizer, 'abcdef', 1)).toThrow();
  });
});

describe('embedding config', () => {
  it('저장된 설정이 유효하다', () => {
    expect(validateEmbeddingConfig(embeddingJson).ok).toBe(true);
    expect(config.dimension).toBe(768);
    expect(config.model.revision).toMatch(/^[0-9a-f]{40}$/);
  });
  it('필수 값이 잘못되면 오류', () => {
    const bad = structuredClone(embeddingJson) as unknown as Record<string, unknown>;
    (bad.files as Record<string, { sha256: string }>).onnx!.sha256 = 'xyz';
    expect(validateEmbeddingConfig(bad).ok).toBe(false);
    expect(validateEmbeddingConfig(null).ok).toBe(false);
  });
  it('모델 파일 URL은 revision에 고정되고 합계 크기가 계산된다', () => {
    const files = modelFiles(config);
    expect(files).toHaveLength(4);
    for (const f of files) expect(f.url).toContain(config.model.revision);
    expect(totalModelBytes(config)).toBe(files.reduce((s, f) => s + f.bytes, 0));
  });
  it('접두어: 질문/문서', () => {
    expect(queryPrefix(config)).toBe('task: search result | query: ');
    expect(documentPrefix(config, '제목')).toBe('title: none | text: ');
    const withTitle: EmbeddingConfig = { ...config, documentTitleMode: 'docTitle' };
    expect(documentPrefix(withTitle, '제목\n  둘째 줄')).toBe('title: 제목 둘째 줄 | text: ');
    expect(documentPrefix(withTitle, '   ')).toBe(config.prefixes.document);
  });
});

describe('EmbeddingEngine', () => {
  it('접두어를 붙이고 L2 정규화된 768차원 벡터를 만든다', async () => {
    fakeTokenizer.seen.length = 0;
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: fakeRunner() });
    const q = await engine.embedQuery('필터 청소');
    const d = await engine.embedDocument({ text: '필터 청소' });
    expect(q).toHaveLength(DIM);
    expect(checkEmbedding(q, { dimension: DIM, normTolerance: 0.001, expectNormalized: true }).ok).toBe(true);
    expect(fakeTokenizer.seen[0]).toBe('task: search result | query: 필터 청소');
    expect(fakeTokenizer.seen[1]).toBe('title: none | text: 필터 청소');
    expect(d.truncated).toBe(false);
    expect(d.vector).not.toEqual(q); // 접두어가 달라 입력이 다르다
  });
  it('같은 입력은 같은 벡터', async () => {
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: fakeRunner() });
    expect(await engine.embedQuery('같은 문장')).toEqual(await engine.embedQuery('같은 문장'));
  });
  it('빈/공백 입력은 모델을 호출하지 않고 EMPTY_INPUT', async () => {
    const runner = fakeRunner();
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner });
    for (const t of ['', '   \n']) {
      await expect(engine.embedQuery(t)).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    }
    await expect(engine.embedDocument({ text: '' })).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    expect(runner.calls).toBe(0);
  });
  it('긴 입력은 maxTokens로 잘리고 truncated로 보고된다', async () => {
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: fakeRunner() });
    const r = await engine.embedDocument({ text: 'a'.repeat(config.maxTokens + 100) });
    expect(r.truncated).toBe(true);
    expect(r.tokenCount).toBe(config.maxTokens);
  });
  it('추론 실패는 RUNTIME_FAILED', async () => {
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: fakeRunner({ fail: true }) });
    await expect(engine.embedQuery('x')).rejects.toMatchObject({ code: 'RUNTIME_FAILED' });
  });
  it('차원이 틀리거나 NaN인 출력은 거부', async () => {
    const short = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: fakeRunner({ vector: [1, 2, 3] }) });
    await expect(short.embedQuery('x')).rejects.toBeInstanceOf(EmbeddingError);
    const nan = new EmbeddingEngine({
      config,
      tokenizer: fakeTokenizer,
      runner: fakeRunner({ vector: Array.from({ length: DIM }, () => Number.NaN) }),
    });
    await expect(nan.embedQuery('x')).rejects.toBeInstanceOf(EmbeddingError);
  });
  it('mean_pooling 모드는 last_hidden_state를 마스크 평균 후 정규화한다', async () => {
    const cfg: EmbeddingConfig = { ...config, output: 'mean_pooling' };
    const runner: ModelRunner = {
      async run({ ids }) {
        const seqLen = ids.length;
        const data = new Float32Array(seqLen * DIM).map((_, i) => (i % DIM) + 1);
        return { lastHiddenState: { data, seqLen, dim: DIM } };
      },
    };
    const engine = new EmbeddingEngine({ config: cfg, tokenizer: fakeTokenizer, runner });
    const v = await engine.embedQuery('abc');
    expect(checkEmbedding(v, { dimension: DIM, normTolerance: 0.001, expectNormalized: true }).ok).toBe(true);
  });
  it('sentence_embedding 출력이 없으면 INVALID_OUTPUT', async () => {
    const runner: ModelRunner = { run: async () => ({}) };
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner });
    await expect(engine.embedQuery('x')).rejects.toMatchObject({ code: 'INVALID_OUTPUT' });
  });
});

describe('vector store meta / builder', () => {
  it('metaFromConfig는 처리 설정을 기록하고 같은 설정과 호환된다', () => {
    const meta = metaFromConfig(config, 'h'.repeat(64), '2000-01-01T00:00:00.000Z');
    expect(meta.processing).toMatchObject({ revision: config.model.revision, output: 'sentence_embedding', maxTokens: 512 });
    expect(checkMetaCompatibility(meta, config)).toEqual([]);
  });
  it('설정이 달라지면 비호환 사유를 알려준다', () => {
    const meta = metaFromConfig(config, 'h'.repeat(64), '2000-01-01T00:00:00.000Z');
    const other: EmbeddingConfig = { ...config, output: 'mean_pooling', maxTokens: 256 };
    const problems = checkMetaCompatibility(meta, other);
    expect(problems.some((p) => p.includes('processing.output'))).toBe(true);
    expect(problems.some((p) => p.includes('processing.maxTokens'))).toBe(true);
    expect(checkMetaCompatibility({ ...meta, processing: undefined }, config)[0]).toContain('processing');
  });

  it('buildVectorStore: 청크마다 벡터, 진행률, chunksHash, 검증 통과', async () => {
    const fx = await buildFixture();
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: fakeRunner() });
    const progress: number[] = [];
    const { store, chunksHash } = await buildVectorStore(fx.chunks, engine, config, { onProgress: (p) => progress.push(p.done) });
    expect(progress).toEqual([1, 2]);
    expect(Object.keys(store.vectors).sort()).toEqual(fx.chunks.map((c) => c.id).sort());
    expect(store.meta?.chunksHash).toBe(chunksHash);
    const manifest = await buildManifest({ products: fx.products, chunks: fx.chunks, vectors: store });
    expect(manifest.counts).toEqual({ products: 3, chunks: 2, vectors: 2 });
    const res = await validateDataset({ products: fx.products, chunks: fx.chunks, vectors: store, manifest }, FIXTURE_OPTIONS);
    expect(res.ok).toBe(true);
  });
  it('buildVectorStore: 하나라도 실패하면 예외(부분 결과 없음)', async () => {
    const fx = await buildFixture();
    let n = 0;
    const flaky: ModelRunner = {
      async run() {
        n += 1;
        if (n === 2) throw new Error('두 번째 실패');
        return { sentenceEmbedding: Array.from({ length: DIM }, (_, i) => i + 1) };
      },
    };
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: flaky });
    await expect(buildVectorStore(fx.chunks, engine, config)).rejects.toMatchObject({ code: 'RUNTIME_FAILED' });
  });
  it('buildVectorStore: 중복 청크 ID는 거부', async () => {
    const fx = await buildFixture();
    const dup = [fx.chunks[0]!, fx.chunks[0]!];
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: fakeRunner() });
    await expect(buildVectorStore(dup, engine, config)).rejects.toThrow('중복');
  });
  it('buildVectorStore: 청크가 없으면 meta null의 빈 스토어', async () => {
    const engine = new EmbeddingEngine({ config, tokenizer: fakeTokenizer, runner: fakeRunner() });
    const { store } = await buildVectorStore([], engine, config);
    expect(store).toEqual({ meta: null, vectors: {} });
  });
});
