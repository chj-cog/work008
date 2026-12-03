/** 상태별 안내 화면 문구(순수 함수). 서로 다른 상황은 서로 다른 제목·설명·조치를 갖는다. */
import type { ChatMessage } from '../types';

export type Tone = 'info' | 'warn' | 'error';
export interface Banner {
  id: string;
  tone: Tone;
  title: string;
  detail: string;
  /** UI가 보여 줄 조치 버튼 종류 */
  action?: 'open_settings' | 'retry_download' | 'new_question';
}

export const SCREEN_BANNERS = {
  no_supported_products: { id: 'no_supported_products', tone: 'info', title: '데이터 준비 중', detail: '아직 질문할 수 있는 제품이 없습니다. 지원 제품의 공식 자료를 준비하고 있습니다.' },
  no_product_selected: { id: 'no_product_selected', tone: 'info', title: '제품을 선택해 주세요', detail: '왼쪽에서 제품을 등록하거나 선택하면 질문할 수 있습니다.' },
  api_not_set: { id: 'api_not_set', tone: 'warn', title: 'AI 서버가 설정되지 않았습니다', detail: '설정에서 API 주소와 모델명을 입력하면 질문할 수 있습니다.', action: 'open_settings' },
  model_download_failed: { id: 'model_download_failed', tone: 'error', title: '검색 모델을 내려받지 못했습니다', detail: '네트워크를 확인한 뒤 다시 시도해 주세요. 한 번 받으면 이 브라우저에 저장됩니다.', action: 'retry_download' },
  planned_product: { id: 'planned_product', tone: 'info', title: '지원 예정 제품입니다', detail: '검증된 공식 자료가 확보되기 전에는 이 제품에 대한 답변을 제공하지 않습니다.' },
  product_unavailable: { id: 'product_unavailable', tone: 'warn', title: '현재 질문할 수 없는 제품입니다', detail: '제품 데이터에서 찾을 수 없거나 준비 중인 제품입니다. 등록을 삭제하거나 다른 제품을 선택해 주세요.' },
} as const satisfies Record<string, Banner>;

/** 답변 메시지의 상태·경고에 따른 안내 배너. 정상 답변에는 null. */
export function answerBanner(m: Pick<ChatMessage, 'answerState' | 'status' | 'answerKind' | 'warnings'>): Banner | null {
  const codes = new Set((m.warnings ?? []).map((w) => w.code));
  switch (m.answerState) {
    case 'api_error':
      return { id: 'server_error', tone: 'error', title: 'AI 서버에 연결하지 못했습니다', detail: '서버 주소·연결 상태를 확인한 뒤 다시 시도해 주세요. 서버 오류가 계속되면 설정에서 연결을 점검하세요.', action: 'open_settings' };
    case 'retrieval_error':
      return { id: 'retrieval_error', tone: 'error', title: '자료를 검색하지 못했습니다', detail: '검색 모델이나 데이터에 문제가 있을 수 있습니다. 잠시 후 다시 시도해 주세요.' };
    case 'no_results':
      return { id: 'no_results', tone: 'info', title: '관련 근거를 찾지 못했습니다', detail: '이 제품의 공식 자료에서 질문과 관련된 내용을 찾지 못했습니다. 질문을 다르게 표현하거나 공식 설명서를 확인해 주세요.', action: 'new_question' };
    case 'context_overflow':
      return { id: 'context_overflow', tone: 'warn', title: '한 번에 처리할 수 있는 양을 넘었습니다', detail: '질문을 더 구체적으로 나누어 다시 물어봐 주세요.', action: 'new_question' };
    case 'cancelled':
      return { id: 'cancelled', tone: 'info', title: '답변 생성을 중지했습니다', detail: '중지된 답변은 평가 대상이 아닙니다.' };
    case 'interrupted':
      return { id: 'interrupted', tone: 'warn', title: '답변 생성이 중간에 끊겼습니다', detail: '연결이 불안정하거나 시간이 초과되었을 수 있습니다. 표시된 내용은 끝까지 생성되지 않았습니다.' };
    case 'unsupported_product':
      return SCREEN_BANNERS.planned_product;
    case 'question_too_long':
      return { id: 'question_too_long', tone: 'warn', title: '질문이 너무 깁니다', detail: '질문을 줄여서 다시 입력해 주세요.' };
    default:
      break;
  }
  if (m.answerKind === 'restricted') {
    return { id: 'condition_failed', tone: 'warn', title: '안전 조건을 확인하지 못해 답변을 제한했습니다', detail: '생성된 답변 대신 이 제품 매뉴얼의 근거 문장만 보여 드립니다. 공식 설명서를 꼭 확인해 주세요.' };
  }
  if (codes.has('WEAK_EVIDENCE')) {
    return { id: 'weak_evidence', tone: 'warn', title: '근거가 충분하지 않을 수 있습니다', detail: '검색된 자료가 질문과 크게 가깝지 않습니다. 출처를 직접 확인하세요.' };
  }
  return null;
}

export interface EmbedderBrief {
  status: 'idle' | 'downloading' | 'loading' | 'ready' | 'error';
  loadedBytes?: number;
  totalBytes?: number;
}

/** 진행 단계 문구. 임베딩 모델 준비 중이면 검색 단계에서 모델 내려받기/불러오기를 구분해 보여 준다. */
export function progressLabel(stage: string, embedder: EmbedderBrief | null, policy: 'immediate' | 'hold_until_verified' | null): string {
  switch (stage) {
    case 'starting':
    case 'validating':
      return '질문을 확인하는 중…';
    case 'retrieving': {
      if (embedder?.status === 'downloading') {
        const pct = embedder.totalBytes && embedder.loadedBytes ? ` (${Math.min(100, Math.round((embedder.loadedBytes / embedder.totalBytes) * 100))}%)` : '';
        return `검색 모델을 내려받는 중…${pct}`;
      }
      if (embedder?.status === 'loading') return '검색 모델을 불러오는 중…';
      return '질문을 분석하고 관련 자료를 찾는 중…';
    }
    case 'building_prompt':
      return '근거를 고르고 질문을 준비하는 중…';
    case 'generating':
      return policy === 'hold_until_verified' ? '답변을 생성하는 중… (검증 후 표시됩니다)' : '답변을 생성하는 중…';
    case 'verifying':
      return '답변과 출처를 검증하는 중…';
    case 'done':
      return '완료';
    default:
      return '처리 중…';
  }
}
