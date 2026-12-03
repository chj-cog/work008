/**
 * LLM-as-a-Judge 실행기. 기존 ChatClient의 JSON 응답(completeJsonResult)만 사용한다(LLM 호출은 api 모듈 한 곳).
 * - stream:false, temperature 0, enableThinking=false(클라이언트 생성 시 judgeClient.ts), JSON 객체 응답.
 * - 응답 검증: 빈 응답·finish_reason=length(잘림)·JSON 파싱·스키마를 단계별로 구분한다.
 * - JSON 파싱/스키마 실패는 1회만 재시도(api.md §3). 그래도 실패하면 error로 기록하며 점수·판정을 채우지 않는다.
 * - 서버가 response_format을 받지 않으면 fallbackClient(responseFormat='none', 프롬프트만으로 JSON 요구)를 명시적으로 사용하고 기록한다.
 * - 취소·타임아웃·API 오류는 throw하지 않고 JudgeRun(error)로 돌려준다. 판정 실패를 정답·오답으로 간주하지 않는다.
 */
import { ApiError, isApiError, type ChatClient } from '../api';
import { answerUnderReview, buildJudgeMessages, DEFAULT_JUDGE_PROMPT, type JudgeSubject } from './judgePrompt';
import type { JudgeErrorKind, JudgeRun, JudgeRunMeta } from './types';
import { biasNote, consistencyWarnings, parseJudgeVerdict } from './verdictSchema';

export type JudgeClient = Pick<ChatClient, 'completeJsonResult'>;

export interface LlmJudgeOptions {
  client: JudgeClient;
  /** responseFormat='none'으로 만든 클라이언트. 서버가 json_object를 지원하지 않을 때만 쓴다. */
  fallbackClient?: JudgeClient;
  judgeModel: string;
  promptVersion?: string;
  timeoutMs?: number;
  maxTokens?: number;
  /** JSON·스키마 오류 시 추가 시도 횟수(기본 1) */
  parseRetries?: number;
  now?: () => Date;
  clock?: () => number;
}

const DEFAULT_MAX_TOKENS = 1024;

function responseFormatUnsupported(e: ApiError): boolean {
  if (e.code === 'invalid_options') return /response_format|json_object/i.test(`${e.message} ${e.hint ?? ''}`);
  if (e.code === 'bad_request') return /response_format|json_object/i.test(`${e.param ?? ''} ${e.detail ?? ''} ${e.message}`);
  return false;
}

function kindOf(e: ApiError): JudgeErrorKind {
  if (e.code === 'timeout') return 'timeout';
  if (e.code === 'aborted') return 'aborted';
  if (e.code === 'truncated') return 'truncated';
  if (e.code === 'parse_error') return 'parse';
  return 'api';
}

export class LlmJudge {
  private readonly promptVersion: string;
  private readonly now: () => Date;
  private readonly clock: () => number;

  constructor(private readonly o: LlmJudgeOptions) {
    this.promptVersion = o.promptVersion ?? DEFAULT_JUDGE_PROMPT;
    this.now = o.now ?? (() => new Date());
    this.clock = o.clock ?? (() => Date.now());
  }

  /** 항상 JudgeRun을 반환한다(throw하지 않음). */
  async judge(subject: JudgeSubject, signal?: AbortSignal): Promise<JudgeRun> {
    if (subject.target === 'generated' && (subject.generatedAnswer === null || subject.generatedAnswer.trim().length === 0)) {
      return { status: 'not_evaluated', target: 'generated', reason: 'no_generated_text' };
    }
    if (answerUnderReview(subject).trim().length === 0) return { status: 'not_evaluated', target: subject.target, reason: 'no_answer' };

    const messages = buildJudgeMessages(subject, this.promptVersion);
    const start = this.clock();
    let client: JudgeClient = this.o.client;
    let jsonMode: JudgeRunMeta['jsonMode'] = 'json_object';
    let attempts = 0;
    let finishReason: string | null = null;
    let parseFailures = 0;
    const maxParseFailures = 1 + (this.o.parseRetries ?? 1);

    const meta = (): JudgeRunMeta => ({
      target: subject.target,
      judgeModel: this.o.judgeModel,
      judgePromptVersion: this.promptVersion,
      jsonMode,
      attempts,
      durationMs: Math.max(0, this.clock() - start),
      judgedAt: this.now().toISOString(),
      finishReason,
      biasNote: biasNote(subject.generationModel, this.o.judgeModel),
    });
    const fail = (errorKind: JudgeErrorKind, errorCode: string, message: string): JudgeRun => ({ status: 'error', errorKind, errorCode, message, ...meta() });

    for (let guard = 0; guard < 6; guard += 1) {
      if (signal?.aborted) return fail('aborted', 'aborted', '평가가 취소되었습니다.');
      attempts += 1;
      try {
        const r = await client.completeJsonResult(messages, {
          temperature: 0,
          maxTokens: this.o.maxTokens ?? DEFAULT_MAX_TOKENS,
          ...(signal ? { signal } : {}),
          ...(this.o.timeoutMs !== undefined ? { timeoutMs: this.o.timeoutMs } : {}),
        });
        finishReason = r.metrics.finishReason;
        // finish_reason이 stop이 아닌 값(length 외: content_filter 등)이면 JSON이 완전하다고 보장할 수 없다.
        if (finishReason !== null && finishReason !== 'stop') {
          return fail('truncated', 'finish_reason', `비정상 종료(finish_reason=${finishReason}): 응답을 신뢰할 수 없어 사용하지 않습니다.`);
        }
        const parsed = parseJudgeVerdict(r.value);
        if (parsed.ok) return { status: 'ok', verdict: parsed.verdict, consistencyWarnings: consistencyWarnings(parsed.verdict), ...meta() };
        parseFailures += 1;
        if (parseFailures >= maxParseFailures) return fail('schema', 'schema_invalid', `Judge 응답이 스키마에 맞지 않습니다: ${parsed.issues.map((i) => `${i.path}(${i.code})`).join(', ')}`);
      } catch (e) {
        if (!isApiError(e)) return fail('api', 'unknown', '평가 중 알 수 없는 오류가 발생했습니다.');
        if (e.code === 'parse_error') {
          parseFailures += 1;
          if (parseFailures >= maxParseFailures) return fail('parse', 'parse_error', 'Judge 응답을 JSON으로 해석하지 못했습니다(재시도 후에도 실패).');
          continue;
        }
        if (responseFormatUnsupported(e) && client !== this.o.fallbackClient) {
          if (!this.o.fallbackClient) return fail('unsupported_json_mode', e.code, '서버가 JSON 객체 응답 옵션을 지원하지 않고 대체 방식이 설정되지 않았습니다.');
          client = this.o.fallbackClient;
          jsonMode = 'prompt_only';
          continue;
        }
        return fail(kindOf(e), e.code, e.message);
      }
    }
    return fail('api', 'retry_limit', '평가 재시도 한도를 넘었습니다.');
  }
}
