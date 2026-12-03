/** 사용자 API 설정 타입 (docs/api.md §2). apiKey는 메모리에서만 유지하며 localStorage·IndexedDB·로그·번들에 넣지 않는다. */

export interface ApiSettings {
  /** 정규화된 Base URL (`.../v1`), 미설정이면 빈 문자열 */
  baseUrl: string;
  model: string;
  apiKey: string;
}

export type ApiConnectionStatus = 'disconnected' | 'checking' | 'connected';
