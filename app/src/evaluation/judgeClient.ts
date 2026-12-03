/** Judge 전용 클라이언트 생성: enableThinking=false, judge temperature 0, JSON 객체 응답(+ 대체용 클라이언트). 키·주소는 호출자가 메모리로만 전달한다. */
import { createApiClientConfig, createOpenAiClient, type ChatClient, type FetchLike } from '../api';
import type { ApiDefaults, ApiProfiles } from '../config';
import type { ApiSettings } from '../types';

export interface JudgeClients {
  client: Pick<ChatClient, 'completeJsonResult'>;
  fallbackClient: Pick<ChatClient, 'completeJsonResult'>;
}

export function createJudgeClients(settings: ApiSettings, defaults: ApiDefaults, profiles: ApiProfiles, overrides: { fetch?: FetchLike } = {}): JudgeClients {
  const base = { enableThinking: false, judgeTemperature: 0, ...(overrides.fetch ? { fetch: overrides.fetch } : {}) };
  return {
    client: createOpenAiClient(createApiClientConfig(settings, defaults, profiles, { ...base, responseFormat: 'json_object' })),
    fallbackClient: createOpenAiClient(createApiClientConfig(settings, defaults, profiles, { ...base, responseFormat: 'none' })),
  };
}
