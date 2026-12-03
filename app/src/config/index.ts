import apiDefaultsJson from './api.defaults.json';
import apiProfilesJson from './api.profiles.json';
import dataJson from './data.config.json';
import promptJson from './prompt.config.json';
import retrievalJson from './retrieval.config.json';
import { IssueCollector, isRecord } from '../data/validators/primitives';
import type { ValidationResult } from '../types';

/** 검색 설정 (docs/rag.md §6). 값은 실험으로 정하며 코드 상수로 두지 않는다. */
export interface RetrievalConfig {
  mode: 'vector' | 'bm25' | 'hybrid';
  modelFilter: boolean;
  vectorTopK: number;
  bm25TopK: number;
  /** 검색 후보 제외 기준: 이 값 미만의 벡터 후보는 융합 입력에서 뺀다(답변 가능 여부 판단이 아님) */
  similarityThreshold: number;
  /** 근거 부족 경고 기준: 결과 중 벡터 점수가 이 값 이상인 것이 없으면 weak_evidence 경고(후보 제외·답변 가능 여부와 별개) */
  weakEvidenceThreshold: number;
  fusion: { method: 'rrf'; k: number };
  finalTopK: number;
  bm25: {
    k1: number;
    b: number;
    /** 이 값 이하의 점수는 후보에서 제외한다. */
    minScore: number;
    /** 토큰화 방식 식별자(BM25 인덱스 메타에 기록). docs/rag.md §4 */
    tokenizer: 'hangul-bigram';
    stopwords: string[];
  };
}

/** 프롬프트·컨텍스트 설정. 문구는 src/prompts/*.json(버전 관리), 여기에는 수치·선택만 둔다. */
export interface PromptConfig {
  language: string;
  /** `{chunkId}` 자리표시자를 포함해야 한다. */
  citationFormat: string;
  /** 사용할 프롬프트 템플릿 버전 (src/prompts 레지스트리의 키). 평가 실험에서 교체한다. */
  promptVersion: string;
  /** 프롬프트에 넣을 근거 청크 최대 수 (검색 finalTopK와 별개) */
  maxEvidenceChunks: number;
  /** 근거 1개 본문 최대 글자 수 (넘으면 중요하지 않은 문장부터 생략, 안전·수치 문장은 보존) */
  maxEvidenceChars: number;
  /** 입력(시스템+근거+질문+대화 기록) 전체의 보수적 글자 수 예산 */
  maxInputChars: number;
  /** 토큰 수 추정용(글자 수 ÷ 이 값). 실제 토큰 수가 아니라 추정값이다. */
  charsPerTokenEstimate: number;
  maxQuestionChars: number;
  history: { maxTurns: number; maxCharsPerMessage: number };
  /** 답변 생성 max_tokens */
  maxOutputTokens: number;
  includeSectionInEvidence: boolean;
  /** 원문 URL을 프롬프트 근거 블록에 넣을지. 기본 false: 사용자에게 보이는 URL은 항상 검증된 청크 데이터에서 가져온다. */
  includeSourceUrlInPrompt: boolean;
  /**
   * 근거 본문 처리 정책.
   * - legacy(기준선): maxEvidenceChars 초과 시 안전·수치 키워드 문장 + 앞쪽 문장만 남기고 나머지 문장을 생략한다.
   * - whole_chunk: 청크를 의미 단위로 보고 문장을 생략하지 않는다(전체 전달). 예산 때문에 못 담으면 청크 단위로 제외하고 기록한다.
   */
  evidencePolicy: 'legacy' | 'whole_chunk';
  /** whole_chunk에서 안전 관련 가능성이 있는 상위 근거를 예산 때문에 담지 못했을 때: block=LLM을 호출하지 않음, warn=경고만 */
  safetyOmission: 'block' | 'warn';
}

/** API 기본값 (docs/api.md). 키·토큰은 포함하지 않는다. */
export interface ApiDefaults {
  defaultBaseUrl: string;
  defaultModel: string;
  /** 답변 생성 temperature (초기 후보 0, 완전한 결정성을 보장하지 않는다) */
  temperature: number;
  /** JSON 응답(자동 판정) temperature */
  judgeTemperature: number;
  maxTokens: number;
  /** false이면 chat_template_kwargs.enable_thinking=false를 보낸다(프로필이 지원할 때) */
  enableThinking: boolean;
  /** JSON 응답 요청 방식. 'none'이면 response_format을 보내지 않는다 */
  responseFormat: 'json_object' | 'none';
  /** api.profiles.json의 키 */
  serverProfile: string;
  /** 'auto'는 ngrok 도메인에만 ngrok-skip-browser-warning 헤더를 붙인다 */
  ngrokSkipWarning: 'auto' | boolean;
  /** 스트리밍에서 stream_options.include_usage를 요청할지 [미확인: 서버 지원] */
  includeStreamUsage: boolean;
  timeoutMs: { check: number; generate: number; json: number };
}

/** 서버 종류별 호환 설정 (api.profiles.json). 지원하지 않는 요청 필드는 보내지 않는다. */
export interface ApiServerProfile {
  label: string;
  chatTemplateKwargs: boolean;
  responseFormatJsonObject: boolean;
  streamUsage: boolean;
}
export type ApiProfiles = Record<string, ApiServerProfile>;

export interface DataConfig {
  dataBasePath: string;
  allowedManufacturers: string[];
  allowedCategories: string[];
}

export interface AppConfig {
  retrieval: RetrievalConfig;
  prompt: PromptConfig;
  api: ApiDefaults;
  apiProfiles: ApiProfiles;
  data: DataConfig;
}

function posInt(c: IssueCollector, v: unknown, path: string): void {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
    c.error('INVALID_VALUE', path, '양의 정수여야 합니다.');
  }
}

export function validateRetrievalConfig(v: unknown): ValidationResult {
  const c = new IssueCollector();
  if (!isRecord(v)) {
    c.error('INVALID_TYPE', 'retrieval', '검색 설정은 객체여야 합니다.');
    return c.result();
  }
  if (!['vector', 'bm25', 'hybrid'].includes(String(v.mode))) {
    c.error('INVALID_ENUM', 'retrieval.mode', 'mode는 vector | bm25 | hybrid 중 하나여야 합니다.');
  }
  if (typeof v.modelFilter !== 'boolean') c.error('INVALID_TYPE', 'retrieval.modelFilter', 'boolean이어야 합니다.');
  posInt(c, v.vectorTopK, 'retrieval.vectorTopK');
  posInt(c, v.bm25TopK, 'retrieval.bm25TopK');
  posInt(c, v.finalTopK, 'retrieval.finalTopK');
  if (typeof v.similarityThreshold !== 'number' || v.similarityThreshold < 0 || v.similarityThreshold > 1) {
    c.error('INVALID_VALUE', 'retrieval.similarityThreshold', '0 이상 1 이하의 숫자여야 합니다.');
  }
  if (typeof v.weakEvidenceThreshold !== 'number' || v.weakEvidenceThreshold < 0 || v.weakEvidenceThreshold > 1) {
    c.error('INVALID_VALUE', 'retrieval.weakEvidenceThreshold', '0 이상 1 이하의 숫자여야 합니다.');
  }
  if (!isRecord(v.fusion) || v.fusion.method !== 'rrf') {
    c.error('INVALID_VALUE', 'retrieval.fusion.method', "현재 지원하는 융합 방식은 'rrf'입니다.");
  } else {
    posInt(c, v.fusion.k, 'retrieval.fusion.k');
  }
  const bm = v.bm25;
  if (!isRecord(bm)) {
    c.error('INVALID_TYPE', 'retrieval.bm25', 'bm25 설정 객체가 필요합니다.');
  } else {
    if (typeof bm.k1 !== 'number' || bm.k1 <= 0) c.error('INVALID_VALUE', 'retrieval.bm25.k1', '0보다 큰 숫자여야 합니다.');
    if (typeof bm.b !== 'number' || bm.b < 0 || bm.b > 1) c.error('INVALID_VALUE', 'retrieval.bm25.b', '0 이상 1 이하의 숫자여야 합니다.');
    if (typeof bm.minScore !== 'number' || bm.minScore < 0) c.error('INVALID_VALUE', 'retrieval.bm25.minScore', '0 이상의 숫자여야 합니다.');
    if (bm.tokenizer !== 'hangul-bigram') c.error('INVALID_ENUM', 'retrieval.bm25.tokenizer', "현재 지원하는 토큰화 방식은 'hangul-bigram'입니다.");
    if (!Array.isArray(bm.stopwords) || !bm.stopwords.every((x) => typeof x === 'string')) {
      c.error('INVALID_TYPE', 'retrieval.bm25.stopwords', '문자열 배열이어야 합니다.');
    }
  }
  return c.result();
}

export function validatePromptConfig(v: unknown): ValidationResult {
  const c = new IssueCollector();
  if (!isRecord(v)) {
    c.error('INVALID_TYPE', 'prompt', '프롬프트 설정은 객체여야 합니다.');
    return c.result();
  }
  if (typeof v.language !== 'string' || v.language.length === 0) {
    c.error('INVALID_VALUE', 'prompt.language', 'language는 비어 있지 않은 문자열이어야 합니다.');
  }
  if (typeof v.citationFormat !== 'string' || !v.citationFormat.includes('{chunkId}')) {
    c.error('INVALID_VALUE', 'prompt.citationFormat', "citationFormat은 '{chunkId}'를 포함해야 합니다.");
  }
  if (typeof v.promptVersion !== 'string' || v.promptVersion.length === 0) {
    c.error('INVALID_VALUE', 'prompt.promptVersion', '프롬프트 버전이 필요합니다.');
  }
  posInt(c, v.maxEvidenceChunks, 'prompt.maxEvidenceChunks');
  posInt(c, v.maxEvidenceChars, 'prompt.maxEvidenceChars');
  posInt(c, v.maxInputChars, 'prompt.maxInputChars');
  posInt(c, v.maxQuestionChars, 'prompt.maxQuestionChars');
  posInt(c, v.maxOutputTokens, 'prompt.maxOutputTokens');
  if (typeof v.charsPerTokenEstimate !== 'number' || !(v.charsPerTokenEstimate > 0)) {
    c.error('INVALID_VALUE', 'prompt.charsPerTokenEstimate', '0보다 큰 숫자여야 합니다.');
  }
  if (!isRecord(v.history)) {
    c.error('INVALID_TYPE', 'prompt.history', 'maxTurns/maxCharsPerMessage 객체가 필요합니다.');
  } else {
    if (typeof v.history.maxTurns !== 'number' || !Number.isInteger(v.history.maxTurns) || v.history.maxTurns < 0) {
      c.error('INVALID_VALUE', 'prompt.history.maxTurns', '0 이상의 정수여야 합니다.');
    }
    posInt(c, v.history.maxCharsPerMessage, 'prompt.history.maxCharsPerMessage');
  }
  if (typeof v.includeSectionInEvidence !== 'boolean') {
    c.error('INVALID_TYPE', 'prompt.includeSectionInEvidence', 'boolean이어야 합니다.');
  }
  if (typeof v.includeSourceUrlInPrompt !== 'boolean') {
    c.error('INVALID_TYPE', 'prompt.includeSourceUrlInPrompt', 'boolean이어야 합니다.');
  }
  if (v.evidencePolicy !== 'legacy' && v.evidencePolicy !== 'whole_chunk') {
    c.error('INVALID_VALUE', 'prompt.evidencePolicy', "'legacy' 또는 'whole_chunk'여야 합니다.");
  }
  if (v.safetyOmission !== 'block' && v.safetyOmission !== 'warn') {
    c.error('INVALID_VALUE', 'prompt.safetyOmission', "'block' 또는 'warn'이어야 합니다.");
  }
  return c.result();
}

export function validateApiDefaults(v: unknown): ValidationResult {
  const c = new IssueCollector();
  if (!isRecord(v)) {
    c.error('INVALID_TYPE', 'api', 'API 기본값은 객체여야 합니다.');
    return c.result();
  }
  if (typeof v.defaultBaseUrl !== 'string') c.error('INVALID_TYPE', 'api.defaultBaseUrl', '문자열이어야 합니다(미설정은 빈 문자열).');
  if (typeof v.defaultModel !== 'string' || v.defaultModel.length === 0) {
    c.error('INVALID_VALUE', 'api.defaultModel', 'defaultModel은 비어 있지 않은 문자열이어야 합니다.');
  }
  for (const key of ['temperature', 'judgeTemperature'] as const) {
    if (typeof v[key] !== 'number' || v[key] < 0 || v[key] > 2) c.error('INVALID_VALUE', `api.${key}`, '0 이상 2 이하의 숫자여야 합니다.');
  }
  posInt(c, v.maxTokens, 'api.maxTokens');
  if (typeof v.enableThinking !== 'boolean') c.error('INVALID_TYPE', 'api.enableThinking', 'boolean이어야 합니다.');
  if (v.responseFormat !== 'json_object' && v.responseFormat !== 'none') {
    c.error('INVALID_ENUM', 'api.responseFormat', "'json_object' 또는 'none'이어야 합니다.");
  }
  if (typeof v.serverProfile !== 'string' || v.serverProfile.length === 0) c.error('INVALID_VALUE', 'api.serverProfile', '서버 프로필 이름이 필요합니다.');
  if (v.ngrokSkipWarning !== 'auto' && typeof v.ngrokSkipWarning !== 'boolean') {
    c.error('INVALID_VALUE', 'api.ngrokSkipWarning', "'auto' 또는 boolean이어야 합니다.");
  }
  if (typeof v.includeStreamUsage !== 'boolean') c.error('INVALID_TYPE', 'api.includeStreamUsage', 'boolean이어야 합니다.');
  if (!isRecord(v.timeoutMs)) {
    c.error('INVALID_TYPE', 'api.timeoutMs', 'check/generate/json 타임아웃 객체가 필요합니다.');
  } else {
    for (const key of ['check', 'generate', 'json'] as const) posInt(c, v.timeoutMs[key], `api.timeoutMs.${key}`);
  }
  return c.result();
}

export function validateApiProfiles(v: unknown, selected?: string): ValidationResult {
  const c = new IssueCollector();
  if (!isRecord(v) || Object.keys(v).length === 0) {
    c.error('INVALID_TYPE', 'apiProfiles', '서버 프로필 객체가 필요합니다.');
    return c.result();
  }
  for (const [name, p] of Object.entries(v)) {
    if (!isRecord(p) || typeof p.label !== 'string') {
      c.error('INVALID_TYPE', `apiProfiles.${name}`, 'label을 가진 객체여야 합니다.');
      continue;
    }
    for (const key of ['chatTemplateKwargs', 'responseFormatJsonObject', 'streamUsage'] as const) {
      if (typeof p[key] !== 'boolean') c.error('INVALID_TYPE', `apiProfiles.${name}.${key}`, 'boolean이어야 합니다.');
    }
  }
  if (selected !== undefined && !(selected in v)) c.error('INVALID_VALUE', 'api.serverProfile', `정의되지 않은 서버 프로필입니다: ${selected}`);
  return c.result();
}

export function validateDataConfig(v: unknown): ValidationResult {
  const c = new IssueCollector();
  if (!isRecord(v)) {
    c.error('INVALID_TYPE', 'data', '데이터 설정은 객체여야 합니다.');
    return c.result();
  }
  if (typeof v.dataBasePath !== 'string' || v.dataBasePath.length === 0) {
    c.error('INVALID_VALUE', 'data.dataBasePath', 'dataBasePath는 비어 있지 않은 문자열이어야 합니다.');
  }
  for (const key of ['allowedManufacturers', 'allowedCategories'] as const) {
    const a = v[key];
    if (!Array.isArray(a) || a.length === 0 || !a.every((x) => typeof x === 'string' && x.length > 0)) {
      c.error('INVALID_TYPE', `data.${key}`, '비어 있지 않은 문자열 배열이어야 합니다.');
    }
  }
  return c.result();
}

/** 번들된 설정을 검증해 반환한다. 잘못된 설정이면 시작 시점에 오류를 낸다. */
export function loadConfig(): AppConfig {
  const checks: [string, ValidationResult][] = [
    ['retrieval', validateRetrievalConfig(retrievalJson)],
    ['prompt', validatePromptConfig(promptJson)],
    ['api', validateApiDefaults(apiDefaultsJson)],
    ['apiProfiles', validateApiProfiles(apiProfilesJson, apiDefaultsJson.serverProfile)],
    ['data', validateDataConfig(dataJson)],
  ];
  const problems = checks.flatMap(([name, r]) =>
    r.issues.filter((i) => i.severity === 'error').map((i) => `[${name}] ${i.path}: ${i.message}`),
  );
  if (problems.length > 0) throw new Error(`설정 오류:\n${problems.join('\n')}`);
  return {
    retrieval: retrievalJson as RetrievalConfig,
    prompt: promptJson as PromptConfig,
    api: apiDefaultsJson as ApiDefaults,
    apiProfiles: apiProfilesJson as ApiProfiles,
    data: dataJson as DataConfig,
  };
}
