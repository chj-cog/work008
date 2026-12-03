import type { ApiDefaults, ApiProfiles, ApiServerProfile } from '../config';
import type { ApiSettings } from '../types';
import { ApiError } from './errors';
import { normalizeBaseUrl } from './settings';

/** fetch 주입용 최소 시그니처 (테스트에서 mock으로 교체) */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ApiClientConfig {
  /** 정규화된 Base URL (…/v1) */
  baseUrl: string;
  model: string;
  /** 메모리에서만 보관한다. 저장소·로그·오류에 넣지 않는다. */
  apiKey: string;
  temperature: number;
  judgeTemperature: number;
  maxTokens: number;
  enableThinking: boolean;
  responseFormat: 'json_object' | 'none';
  profile: ApiServerProfile;
  ngrokSkipWarning: 'auto' | boolean;
  includeStreamUsage: boolean;
  timeoutMs: { check: number; generate: number; json: number };
  /** 서버별 추가 요청 필드(예: top_p). model/messages/stream은 덮어쓸 수 없다. */
  extraBody?: Record<string, unknown>;
  fetch?: FetchLike;
  now?: () => number;
}

export interface ClientOverrides {
  temperature?: number;
  judgeTemperature?: number;
  maxTokens?: number;
  enableThinking?: boolean;
  responseFormat?: 'json_object' | 'none';
  serverProfile?: string;
  ngrokSkipWarning?: 'auto' | boolean;
  includeStreamUsage?: boolean;
  timeoutMs?: Partial<ApiClientConfig['timeoutMs']>;
  extraBody?: Record<string, unknown>;
  fetch?: FetchLike;
  now?: () => number;
}

/** 사용자 설정 + 기본값(설정 파일) + 서버 프로필 → 클라이언트 설정. 잘못되면 ApiError. */
export function createApiClientConfig(
  settings: ApiSettings,
  defaults: ApiDefaults,
  profiles: ApiProfiles,
  overrides: ClientOverrides = {},
): ApiClientConfig {
  const baseUrl = normalizeBaseUrl(settings.baseUrl);
  if (baseUrl === null) {
    throw new ApiError('invalid_url', 'API 주소가 올바르지 않습니다.', { hint: 'http(s):// 로 시작하는 주소(예: ngrok HTTPS 주소)를 입력하세요.' });
  }
  const model = settings.model.trim();
  if (model.length === 0) throw new ApiError('invalid_options', '모델명이 비어 있습니다.', { hint: '설정에서 모델명을 입력하세요.' });
  const profileName = overrides.serverProfile ?? defaults.serverProfile;
  const profile = profiles[profileName];
  if (!profile) {
    throw new ApiError('invalid_options', `알 수 없는 서버 프로필입니다: ${profileName}`, { hint: `사용 가능: ${Object.keys(profiles).join(', ')}` });
  }
  const cfg: ApiClientConfig = {
    baseUrl,
    model,
    apiKey: settings.apiKey,
    temperature: overrides.temperature ?? defaults.temperature,
    judgeTemperature: overrides.judgeTemperature ?? defaults.judgeTemperature,
    maxTokens: overrides.maxTokens ?? defaults.maxTokens,
    enableThinking: overrides.enableThinking ?? defaults.enableThinking,
    responseFormat: overrides.responseFormat ?? defaults.responseFormat,
    profile,
    ngrokSkipWarning: overrides.ngrokSkipWarning ?? defaults.ngrokSkipWarning,
    includeStreamUsage: overrides.includeStreamUsage ?? defaults.includeStreamUsage,
    timeoutMs: { ...defaults.timeoutMs, ...overrides.timeoutMs },
  };
  if (overrides.extraBody) cfg.extraBody = overrides.extraBody;
  if (overrides.fetch) cfg.fetch = overrides.fetch;
  if (overrides.now) cfg.now = overrides.now;
  assertValidConfig(cfg);
  return cfg;
}

function assertValidConfig(cfg: ApiClientConfig): void {
  if (!Number.isFinite(cfg.temperature) || cfg.temperature < 0 || cfg.temperature > 2) {
    throw new ApiError('invalid_options', 'temperature는 0 이상 2 이하여야 합니다.');
  }
  if (!Number.isFinite(cfg.judgeTemperature) || cfg.judgeTemperature < 0 || cfg.judgeTemperature > 2) {
    throw new ApiError('invalid_options', 'judge temperature는 0 이상 2 이하여야 합니다.');
  }
  if (!Number.isInteger(cfg.maxTokens) || cfg.maxTokens <= 0) throw new ApiError('invalid_options', 'maxTokens는 양의 정수여야 합니다.');
  for (const [k, v] of Object.entries(cfg.timeoutMs)) {
    if (!Number.isFinite(v) || v <= 0) throw new ApiError('invalid_options', `timeout(${k})은 양수(ms)여야 합니다.`);
  }
}

const NGROK_HOST = /(^|\.)ngrok(-free)?\.(app|dev|io)$|(^|\.)ngrok\.pizza$/i;

/** ngrok-skip-browser-warning 헤더를 붙일지. auto는 ngrok 도메인에만 붙인다(타 서버에 불필요한 preflight 방지). */
export function shouldSkipNgrokWarning(baseUrl: string, setting: 'auto' | boolean): boolean {
  if (typeof setting === 'boolean') return setting;
  try {
    return NGROK_HOST.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

export type RequestKind = 'models' | 'json' | 'stream';

export function buildHeaders(cfg: ApiClientConfig, kind: RequestKind): Record<string, string> {
  const h: Record<string, string> = { Accept: kind === 'stream' ? 'text/event-stream' : 'application/json' };
  if (kind !== 'models') h['Content-Type'] = 'application/json';
  if (cfg.apiKey.length > 0) h.Authorization = `Bearer ${cfg.apiKey}`;
  if (shouldSkipNgrokWarning(cfg.baseUrl, cfg.ngrokSkipWarning)) h['ngrok-skip-browser-warning'] = 'true';
  return h;
}

export interface LlmMessageLike {
  role: string;
  content: string;
}

export interface BodyOptions {
  stream: boolean;
  json: boolean;
  temperature?: number;
  maxTokens?: number;
  extraBody?: Record<string, unknown>;
}

const RESERVED = new Set(['model', 'messages', 'stream']);

/** POST /chat/completions 본문. 프로필이 지원하지 않는 옵션은 보내지 않고, 요청이 불가능하면 원인을 알린다. */
export function buildChatBody(cfg: ApiClientConfig, messages: readonly LlmMessageLike[], o: BodyOptions): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    temperature: o.temperature ?? (o.json ? cfg.judgeTemperature : cfg.temperature),
    max_tokens: o.maxTokens ?? cfg.maxTokens,
    stream: o.stream,
  };
  if (cfg.profile.chatTemplateKwargs) body.chat_template_kwargs = { enable_thinking: cfg.enableThinking };
  if (o.json && cfg.responseFormat === 'json_object') {
    if (!cfg.profile.responseFormatJsonObject) {
      throw new ApiError('invalid_options', '선택한 서버 프로필은 response_format(json_object)을 지원하지 않습니다.', {
        hint: "설정에서 responseFormat을 'none'으로 바꾸고 프롬프트로 JSON을 요구하세요.",
      });
    }
    body.response_format = { type: 'json_object' };
  }
  if (o.stream && cfg.includeStreamUsage) {
    if (!cfg.profile.streamUsage) {
      throw new ApiError('invalid_options', '선택한 서버 프로필은 stream_options(include_usage)를 지원하지 않습니다.', {
        hint: 'includeStreamUsage를 끄세요. 토큰 사용량은 미확인(null)으로 기록됩니다.',
      });
    }
    body.stream_options = { include_usage: true };
  }
  const extra = { ...cfg.extraBody, ...o.extraBody };
  for (const [k, v] of Object.entries(extra)) {
    if (RESERVED.has(k)) throw new ApiError('invalid_options', `추가 옵션으로 '${k}'를 덮어쓸 수 없습니다.`);
    if (k === 'chat_template_kwargs' && typeof v === 'object' && v !== null && typeof body.chat_template_kwargs === 'object') {
      body.chat_template_kwargs = { ...(body.chat_template_kwargs as object), ...(v as object) };
    } else {
      body[k] = v;
    }
  }
  return body;
}

/** 외부로 전송되는 정보의 요약 (설정 화면 고지용). 값(키)은 포함하지 않는다. */
export interface OutboundDescription {
  host: string;
  url: string;
  headerNames: string[];
  bodyFields: string[];
  note: string;
}

export function describeOutbound(cfg: ApiClientConfig): OutboundDescription {
  const body = buildChatBody(cfg, [{ role: 'user', content: '' }], { stream: true, json: false });
  return {
    host: new URL(cfg.baseUrl).host,
    url: `${cfg.baseUrl}/chat/completions`,
    headerNames: Object.keys(buildHeaders(cfg, 'stream')),
    bodyFields: Object.keys(body),
    note: '질문과 검색된 매뉴얼 근거 문장이 위 서버로 전송됩니다. API 키는 Authorization 헤더로만 전송되며 저장되지 않습니다.',
  };
}
