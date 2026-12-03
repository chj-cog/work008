import { describe, expect, it } from 'vitest';
import { validateChatMessage, validateJudgeResult, validateUserFeedback } from '../src/data/validators/records';

const NOW = '2000-01-01T00:00:00.000Z';
const message = {
  id: 'm1',
  conversationId: 'c1',
  productId: 'testco-tc-100',
  role: 'assistant',
  content: '가상 답변',
  createdAt: NOW,
  status: 'complete',
  responseType: 'answered',
  retrievedChunkIds: ['fx-001'],
  citedChunkIds: ['fx-001'],
};

describe('대화 메시지', () => {
  it('유효한 메시지 통과', () => expect(validateChatMessage(message).ok).toBe(true));
  it('필수 필드 누락', () => {
    const { content: _content, ...rest } = message;
    void _content;
    expect(validateChatMessage(rest).issues.map((i) => i.code)).toContain('MISSING_FIELD');
  });
  it('잘못된 role/responseType/status', () => {
    expect(validateChatMessage({ ...message, role: 'system' }).ok).toBe(false);
    expect(validateChatMessage({ ...message, responseType: 'guess' }).ok).toBe(false);
    expect(validateChatMessage({ ...message, status: 'weird' }).ok).toBe(false);
  });
  it('인용 ID 형식 오류', () => {
    expect(validateChatMessage({ ...message, citedChunkIds: [1] }).ok).toBe(false);
  });
});

describe('자동 판정 결과', () => {
  const ok = { status: 'ok', messageId: 'm1', model: 'x', judgedAt: NOW, grounded: true, correct: true, appropriate: true, safety: true, reason: '이유' };
  it('ok 결과 통과', () => expect(validateJudgeResult(ok).ok).toBe(true));
  it('judge_error는 error 필드가 필요하다', () => {
    const err = { status: 'judge_error', messageId: 'm1', model: 'x', judgedAt: NOW };
    expect(validateJudgeResult(err).ok).toBe(false);
    expect(validateJudgeResult({ ...err, error: 'JSON 파싱 실패' }).ok).toBe(true);
  });
  it('boolean 필드가 아니면 실패', () => {
    expect(validateJudgeResult({ ...ok, grounded: 'yes' }).ok).toBe(false);
  });
});

describe('사용자 피드백', () => {
  const fb = { id: 'f1', messageId: 'm1', rating: 'up', createdAt: NOW };
  it('유효한 피드백 통과', () => expect(validateUserFeedback(fb).ok).toBe(true));
  it('잘못된 rating', () => expect(validateUserFeedback({ ...fb, rating: 'meh' }).ok).toBe(false));
  it('messageId 누락', () => {
    const { messageId: _m, ...rest } = fb;
    void _m;
    expect(validateUserFeedback(rest).ok).toBe(false);
  });
});
