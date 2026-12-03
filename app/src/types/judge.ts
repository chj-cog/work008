/** 자동 판정 결과 타입 (docs/evaluation.md §3). 스키마는 [실험]이므로 초기안. */

export interface JudgeScores {
  grounded: boolean;
  correct: boolean;
  appropriate: boolean;
  safety: boolean;
  reason: string;
}

export type JudgeResult =
  | ({ status: 'ok'; messageId: string; judgedAt: string; model: string } & JudgeScores)
  | { status: 'judge_error'; messageId: string; judgedAt: string; model: string; error: string };
