import embeddingJson from '../config/embedding.config.json';
import { IssueCollector, isRecord } from '../data/validators/primitives';
import type { ValidationResult, VectorStoreMeta } from '../types';

/**
 * 임베딩 설정 (docs/embedding.md). Node 스크립트와 브라우저가 같은 파일을 읽는다.
 * 문서·질문 임베딩은 반드시 같은 설정을 쓴다 (docs/data.md §4).
 */
export interface ModelFileSpec {
  path: string;
  bytes: number;
  sha256: string;
}

export interface EmbeddingConfig {
  model: { repo: string; revision: string; quantization: string; license: string };
  files: {
    onnx: ModelFileSpec;
    onnxData: ModelFileSpec & { externalDataName: string };
    tokenizer: ModelFileSpec;
    tokenizerConfig: ModelFileSpec;
  };
  dimension: number;
  /** 토큰 수 상한(특수 토큰 포함). 넘으면 앞부분을 남기고 마지막 EOS는 유지한다. */
  maxTokens: number;
  /**
   * sentence_embedding: 모델 그래프의 sentence_embedding 출력(평균 풀링 + Dense + 정규화가 내장, 공식 권장).
   * mean_pooling   : last_hidden_state를 attention_mask 기반 평균 풀링 후 L2 정규화
   *                  (모델 학습 시 쓰인 Dense 층이 빠져 벡터 공간이 달라지므로 기본값이 아니다).
   */
  output: 'sentence_embedding' | 'mean_pooling';
  normalize: boolean;
  prefixes: { document: string; query: string };
  /** none: `title: none | text: `, docTitle: `title: <docTitle> | text: ` */
  documentTitleMode: 'none' | 'docTitle';
  runtime: { provider: 'wasm'; numThreads: number };
  verify: { normTolerance: number; nodeBrowserMinCosine: number };
}

function checkFile(c: IssueCollector, f: unknown, path: string): void {
  if (!isRecord(f)) return c.error('INVALID_TYPE', path, '파일 정보는 객체여야 합니다.');
  if (typeof f.path !== 'string' || f.path.length === 0 || f.path.includes('..') || f.path.startsWith('/')) {
    c.error('INVALID_VALUE', `${path}.path`, '저장소 안의 상대 경로여야 합니다.');
  }
  if (typeof f.bytes !== 'number' || !Number.isInteger(f.bytes) || f.bytes <= 0) {
    c.error('INVALID_VALUE', `${path}.bytes`, '양의 정수여야 합니다.');
  }
  if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) {
    c.error('INVALID_VALUE', `${path}.sha256`, '64자리 소문자 16진수여야 합니다.');
  }
}

export function validateEmbeddingConfig(v: unknown): ValidationResult {
  const c = new IssueCollector();
  if (!isRecord(v)) {
    c.error('INVALID_TYPE', 'embedding', '임베딩 설정은 객체여야 합니다.');
    return c.result();
  }
  const m = v.model;
  if (!isRecord(m) || typeof m.repo !== 'string' || !/^[0-9a-f]{40}$/.test(String(m.revision))) {
    c.error('INVALID_VALUE', 'embedding.model', 'repo 문자열과 40자리 커밋 해시 revision이 필요합니다 (리비전 고정).');
  }
  const files = v.files;
  if (!isRecord(files)) {
    c.error('MISSING_FIELD', 'embedding.files', "필수 필드 'files'가 없습니다.");
  } else {
    for (const k of ['onnx', 'onnxData', 'tokenizer', 'tokenizerConfig']) checkFile(c, files[k], `embedding.files.${k}`);
    const od = files.onnxData;
    if (isRecord(od) && (typeof od.externalDataName !== 'string' || od.externalDataName.length === 0)) {
      c.error('INVALID_VALUE', 'embedding.files.onnxData.externalDataName', '외부 가중치 파일 이름이 필요합니다.');
    }
  }
  for (const k of ['dimension', 'maxTokens'] as const) {
    const n = v[k];
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) c.error('INVALID_VALUE', `embedding.${k}`, '양의 정수여야 합니다.');
  }
  if (v.output !== 'sentence_embedding' && v.output !== 'mean_pooling') {
    c.error('INVALID_ENUM', 'embedding.output', 'output은 sentence_embedding | mean_pooling 중 하나여야 합니다.');
  }
  if (typeof v.normalize !== 'boolean') c.error('INVALID_TYPE', 'embedding.normalize', 'boolean이어야 합니다.');
  const p = v.prefixes;
  if (!isRecord(p) || typeof p.document !== 'string' || typeof p.query !== 'string') {
    c.error('INVALID_TYPE', 'embedding.prefixes', 'document·query 접두어 문자열이 필요합니다 (없으면 빈 문자열).');
  }
  if (v.documentTitleMode !== 'none' && v.documentTitleMode !== 'docTitle') {
    c.error('INVALID_ENUM', 'embedding.documentTitleMode', 'none | docTitle 중 하나여야 합니다.');
  }
  const r = v.runtime;
  if (!isRecord(r) || r.provider !== 'wasm' || typeof r.numThreads !== 'number' || r.numThreads < 1) {
    c.error('INVALID_VALUE', 'embedding.runtime', "provider는 'wasm', numThreads는 1 이상이어야 합니다.");
  }
  const vf = v.verify;
  if (!isRecord(vf) || typeof vf.normTolerance !== 'number' || typeof vf.nodeBrowserMinCosine !== 'number') {
    c.error('INVALID_TYPE', 'embedding.verify', 'normTolerance와 nodeBrowserMinCosine 숫자가 필요합니다.');
  }
  return c.result();
}

export function loadEmbeddingConfig(): EmbeddingConfig {
  const r = validateEmbeddingConfig(embeddingJson);
  if (!r.ok) {
    throw new Error(
      `임베딩 설정 오류:\n${r.issues.filter((i) => i.severity === 'error').map((i) => `${i.path}: ${i.message}`).join('\n')}`,
    );
  }
  return embeddingJson as EmbeddingConfig;
}

export type ModelFileKey = keyof EmbeddingConfig['files'];

export interface ModelFile extends ModelFileSpec {
  key: ModelFileKey;
  url: string;
}

export function modelFileUrl(config: EmbeddingConfig, path: string): string {
  return `https://huggingface.co/${config.model.repo}/resolve/${config.model.revision}/${path}`;
}

/** 다운로드해야 하는 파일 4개(순서 고정). */
export function modelFiles(config: EmbeddingConfig): ModelFile[] {
  const keys: ModelFileKey[] = ['tokenizerConfig', 'tokenizer', 'onnx', 'onnxData'];
  return keys.map((key) => ({ key, ...config.files[key], url: modelFileUrl(config, config.files[key].path) }));
}

export function totalModelBytes(config: EmbeddingConfig): number {
  return modelFiles(config).reduce((s, f) => s + f.bytes, 0);
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function documentPrefix(config: EmbeddingConfig, title?: string): string {
  if (config.documentTitleMode === 'docTitle' && title && oneLine(title).length > 0) {
    return `title: ${oneLine(title)} | text: `;
  }
  return config.prefixes.document;
}

export function queryPrefix(config: EmbeddingConfig): string {
  return config.prefixes.query;
}

/** vectors.json meta.processing에 기록하는 처리 설정. 질문 임베딩과의 호환성 검사에 쓴다. */
export function processingRecord(config: EmbeddingConfig): Record<string, string | number | boolean> {
  return {
    repo: config.model.repo,
    revision: config.model.revision,
    quantization: config.model.quantization,
    onnxFile: config.files.onnx.path,
    onnxDataFile: config.files.onnxData.path,
    tokenizerFile: config.files.tokenizer.path,
    tokenizerSha256: config.files.tokenizer.sha256,
    output: config.output,
    normalize: config.normalize,
    maxTokens: config.maxTokens,
    documentTitleMode: config.documentTitleMode,
    runtime: config.runtime.provider,
  };
}

export function metaFromConfig(config: EmbeddingConfig, chunksHash: string, createdAt: string): VectorStoreMeta {
  return {
    embeddingModel: config.model.repo,
    dimension: config.dimension,
    normalize: config.normalize,
    prefixDoc:
      config.documentTitleMode === 'docTitle' ? 'title: {docTitle} | text: ' : config.prefixes.document,
    prefixQuery: config.prefixes.query,
    chunksHash,
    createdAt,
    processing: processingRecord(config),
  };
}

/**
 * 벡터스토어 meta와 현재 임베딩 설정이 호환되는지 검사한다. 다르면 사유 목록(비어 있으면 호환).
 * 질문 임베딩을 다른 설정으로 만들면 문서와 벡터 공간이 달라져 검색 결과가 무의미해진다.
 */
export function checkMetaCompatibility(meta: VectorStoreMeta, config: EmbeddingConfig): string[] {
  const expected = metaFromConfig(config, meta.chunksHash, meta.createdAt);
  const problems: string[] = [];
  const cmp = (name: string, a: unknown, b: unknown) => {
    if (a !== b) problems.push(`${name}: 벡터스토어=${String(a)}, 현재 설정=${String(b)}`);
  };
  cmp('embeddingModel', meta.embeddingModel, expected.embeddingModel);
  cmp('dimension', meta.dimension, expected.dimension);
  cmp('normalize', meta.normalize, expected.normalize);
  cmp('prefixDoc', meta.prefixDoc, expected.prefixDoc);
  cmp('prefixQuery', meta.prefixQuery, expected.prefixQuery);
  if (!meta.processing) {
    problems.push('processing: 벡터스토어에 처리 설정 기록이 없습니다.');
  } else {
    for (const [k, v] of Object.entries(expected.processing ?? {})) cmp(`processing.${k}`, meta.processing[k], v);
  }
  return problems;
}
