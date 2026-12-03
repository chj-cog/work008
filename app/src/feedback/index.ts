/** 사용자 피드백 저장소 인터페이스 (구현은 A-9). messageId로 답변·판정과 연결한다. */
import type { UserFeedback } from '../types';

export interface FeedbackStore {
  save(feedback: UserFeedback): Promise<void>;
  getByMessageId(messageId: string): Promise<UserFeedback | undefined>;
  list(): Promise<UserFeedback[]>;
}
