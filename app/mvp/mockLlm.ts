/**
 * 모의 LLM 클라이언트: 실제 AI가 아니다. 서버 없이 화면·검증 흐름을 확인하는 용도(`?mock=1`, 테스트).
 * 규칙 엔진의 결과를 LLM 응답 프로토콜(JSON)로 포장해 돌려준다. 답변 품질 검증과는 무관하다.
 */
import type { JsonResult } from '../src/api';
import { respond, start, type State } from './engine';
import type { LlmClient } from './llm';

const metrics = { totalMs: 1, firstTokenMs: null, status: 200, model: 'mock-llm', finishReason: 'stop', usage: null };

export function createMockLlm(prefix = '(모의 AI) '): LlmClient {
  let state: State = start().state;
  return {
    async completeJsonResult(messages): Promise<JsonResult> {
      const last = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const turn = respond(state, last);
      state = turn.state;
      const reply = turn.replies[0];
      const stage = turn.state.stage;
      const intent = stage === 'solving' ? 'solve' : stage === 'need_symptom' ? 'clarify' : stage === 'need_device' ? 'ask_device' : /서비스센터/.test(reply?.text ?? '') ? 'escalate' : 'resolved';
      const value = {
        intent,
        deviceId: turn.state.deviceId ?? null,
        symptomId: turn.state.symptomId ?? null,
        stepIndex: stage === 'solving' ? turn.state.step : null,
        message: `${prefix}${reply?.text ?? ''}`,
        options: reply?.options ?? [],
      };
      return { value, rawText: JSON.stringify(value), metrics };
    },
  };
}
