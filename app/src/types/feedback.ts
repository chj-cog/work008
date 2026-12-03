/** 사용자 피드백 타입. messageId로 답변·자동 판정과 연결한다 (docs/evaluation.md §4). */

export const FEEDBACK_RATINGS = ['up', 'down'] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

export const FEEDBACK_REASONS = ['inaccurate', 'missing_info', 'irrelevant', 'source_wrong', 'other'] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

export interface UserFeedback {
  id: string;
  messageId: string;
  rating: FeedbackRating;
  /** 선택 사유(선택 사항) */
  reason?: FeedbackReason;
  comment?: string;
  createdAt: string;
}
