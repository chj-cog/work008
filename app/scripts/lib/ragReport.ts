/** A-8 실서버 검증 결과의 직렬화(비밀 제거)와 Markdown 렌더링. */
import { buildChatBody } from '../../src/api/options';
import type { ApiClientConfig } from '../../src/api';
import type { GenerationResult } from '../../src/generation';
import type { ScenarioEvaluation } from './ragEval';
import type { RagScenario } from './ragScenarios';

/** 호출 진단(비밀 제거): 반복되는 network 오류의 원인을 가리기 위한 기록. 주소·키·본문은 담지 않는다. */
export interface CallDiagnostics {
  /** 실행 중 LLM 호출 순번(차단된 시나리오 제외, 1부터) */
  llmCallIndex: number | null;
  /** 실행 시작으로부터 이 시나리오 시작까지 ms */
  startOffsetMs: number;
  /** 직전 LLM 호출 종료 후 이번 호출 시작까지의 간격(ms). 첫 호출이면 null */
  sincePrevLlmCallEndMs: number | null;
  retrievalMs: number | null;
  /** 생성 호출 시작부터 종료(또는 실패)까지 */
  generationMs: number | null;
  firstTokenReceived: boolean;
  errorCode: string | null;
  errorStatus: number | null;
  /** 첫 토큰 전 실패인지 이후 중단인지(응답 헤더 수신 여부는 구분하지 못한다) */
  errorPhase: 'before_first_token' | 'after_first_token' | null;
  streamInterrupted: boolean;
  causeInfo: { name: string | null; code: string | null; nestedCode: string | null } | null;
  inputChars: number | null;
}

export interface ScenarioRecord {
  scenario: RagScenario;
  result: GenerationResult;
  evaluation: ScenarioEvaluation;
  /** 반복 실행 번호(1부터) */
  repeatIndex?: number;
  diagnostics?: CallDiagnostics;
}

export interface RunSettings {
  scenarioVersion: string;
  startedAt: string;
  practiceMode: boolean;
  authentication: '적용(키 없는 요청 거부 확인)' | '미적용(실습 모드, 인증 없는 서버)';
  modelName: string;
  /** 프롬프트 템플릿 버전(실제 적용값)과 근거 보존 정책(실제 적용값) */
  promptVersion: string;
  evidencePolicy: string;
  safetyOmission: string;
  systemPromptChars: number;
  /** 인용 규격(프롬프트 템플릿이 정함)과 실제 마커 형식 */
  citationSpec: 'legacy' | 'explicit';
  citationFormat: string;
  /** 필수 조건 검증(E4): 실행 중 활성화 여부 */
  requiredConditionPolicy: 'enforce' | 'off';
  repeat: number;
  /** RAG 스트리밍 요청에 실제로 실리는 값(buildChatBody로 계산). API 기본값과 구분한다. */
  ragRequest: { temperature: number; maxTokens: number; stream: boolean; enableThinkingSent: boolean | null; responseFormatSent: boolean };
  /** API 기본값(JSON 응답 호출 등 다른 호출의 기본). RAG 요청값이 아니다. */
  apiDefaults: { temperature: number; maxTokens: number; responseFormat: string; enableThinking: boolean };
  retrieval: Record<string, unknown>;
  prompt: Record<string, unknown>;
  embedding: { model: string; revision: string | null; dtype: string | null };
  dataset: string;
  sequential: true;
}

export const RUN_NOTE =
  '이 결과는 가상 제조사 testco의 fixture 데이터로 수행한 기술 점검이다. 실제 가전제품 답변 품질을 뜻하지 않는다. ' +
  '자동 검사는 ID·상태·구조 확인과 키워드 휴리스틱뿐이며 의미적 정확성은 사람이 확인해야 한다(humanReview는 미검증). LLM 판정은 A-10.';

/** 주소·키 값이 문자열에 남아 있으면 자리표시자로 바꾼다. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s.length >= 4) out = out.split(s).join('<REDACTED>');
  }
  return out;
}

/** 직렬화한 결과가 비밀 값을 포함하는지(호스트명·키·토큰 형태). 테스트와 저장 직전 검사에 쓴다. */
export function findSecrets(text: string, secrets: readonly string[]): string[] {
  const found: string[] = [];
  for (const s of secrets) if (s.length >= 4 && text.includes(s)) found.push('secret-value');
  if (/ngrok[-\w.]*\.(app|io|dev)/i.test(text)) found.push('ngrok-host');
  if (/sk-[A-Za-z0-9]{16,}/.test(text)) found.push('api-key-pattern');
  if (/https?:\/\/[^\s"']*\.(ngrok|trycloudflare)/i.test(text)) found.push('tunnel-url');
  return found;
}

/**
 * 생성 답변(LLM)의 평가와 최종 제공 답변(프로그램 처리 후)의 평가를 분리한다.
 * 제한 답변을 제공했다는 사실은 모델 답변 정확도의 성공이 아니다: 생성 답변의 자동 판정은 그대로 두고, 전달 결과만 따로 기록한다.
 */
export function finalAnswerAssessment(r: GenerationResult, e: ScenarioEvaluation) {
  const kind = r.state === 'completed' ? r.finalAnswer.kind : null;
  return {
    generatedAnswer: { autoVerdict: e.autoVerdict, note: '모델이 생성한 답변(answerText)에 대한 자동 검사 결과. 프로그램 제한과 무관하다.' },
    finalAnswer: {
      delivered: kind ?? 'none',
      restrictedByProgram: kind === 'restricted',
      reason: r.finalAnswer.reason,
      note:
        kind === 'restricted'
          ? '프로그램이 안전 필수 조건 미충족으로 생성 답변 대신 제한 답변(근거 원문 문장+공식 설명서 안내)을 제공했다. 모델 답변이 성공했다는 뜻이 아니며 모델 정확도 평가에 넣지 않는다.'
          : kind === 'generated'
            ? '생성 답변이 그대로 제공되었다(필수 조건 게이트 ' + r.requiredConditions.gate + '). 통과·verified는 프로그램 규칙 충족일 뿐 의미적 안전성을 보장하지 않는다.'
            : 'LLM 답변이 없어 최종 답변을 만들지 않았다.',
      modelSuccessCredited: false,
    },
  };
}

export function toJson(settings: RunSettings, records: readonly ScenarioRecord[], secrets: readonly string[]): string {
  const doc = {
    note: RUN_NOTE,
    settings,
    scenarios: records.map((x) => {
      const { scenario: s, result: r, evaluation: e } = x;
      return {
      id: s.id,
      title: s.title,
      kind: s.kind,
      productId: s.productId,
      question: s.question,
      expected: {
        answer: s.expectedAnswer,
        llmExpected: s.llmExpected,
        allowedStates: s.allowedStates,
        evidenceIds: s.expectedEvidenceIds,
        citedIds: s.expectedCitedIds,
        forbiddenCitedIds: s.forbiddenCitedIds,
        responseTypes: s.allowedResponseTypes,
      },
      repeatIndex: x.repeatIndex ?? 1,
      diagnostics: x.diagnostics ?? null,
      actual: {
        state: r.state,
        llmCalled: e.llmCalled,
        responseType: r.responseType,
        answerText: r.answerText,
        rawAnswerText: r.rawAnswerText,
        userMessage: r.userMessage,
        retrievedIds: r.retrieval?.results.map((x) => x.chunkId) ?? [],
        retrievalStatus: r.retrieval?.status ?? null,
        promptEvidenceIds: r.usedEvidenceIds,
        excludedEvidence: r.excludedEvidence,
        validCitations: r.citations.validIds,
        invalidCitations: r.citations.invalid,
        citationStatus: r.citations.status,
        citation: {
          spec: r.citations.spec,
          legacyIds: r.citations.legacyIds,
          malformedMarkers: r.citations.malformedMarkers,
          duplicateIds: r.citations.duplicateIds,
          plainBrackets: r.citations.plainBrackets,
          malformedIds: r.citations.malformedIds,
          sources: r.citationSources,
          semanticallyVerified: r.citations.semanticallyVerified,
        },
        streamPolicy: r.streamPolicy,
        requiredConditions: {
          status: r.requiredConditions.status,
          gate: r.requiredConditions.gate,
          programRulesOnly: r.requiredConditions.programRulesOnly,
          safetyChunkIds: r.requiredConditions.safetyChunkIds,
          unclassifiedRiskChunkIds: r.requiredConditions.unclassifiedRiskChunkIds,
          conditions: r.requiredConditions.results.map((c) => ({ chunkId: c.chunkId, conditionId: c.conditionId, status: c.status, safety: c.safety, reason: c.reason, steps: c.steps })),
        },
        finalAnswerText: r.finalAnswer.text,
        finalAnswerKind: r.finalAnswer.kind,
        finalAnswerFailedConditions: r.finalAnswer.failedConditions,
        warnings: r.warnings.map((w) => w.code),
        context: r.context,
        error: r.error,
      },
      measurements: {
        firstTokenMs: r.timing.firstTokenMs,
        generationMs: r.timing.generationMs,
        retrievalMs: r.timing.retrievalMs,
        totalMs: r.timing.totalMs,
        finishReason: r.finishReason,
        usage: r.usage,
        modelReported: r.model.reported,
      },
      assessment: finalAnswerAssessment(r, e),
      checks: e.checks,
      autoVerdict: e.autoVerdict,
      failureCauses: e.causes,
      lowOverlapSentences: e.lowOverlapSentences,
      humanReview: e.humanReview,
      };
    }),
  };
  return scrub(JSON.stringify(doc, null, 2), secrets);
}

const VERDICT_LABEL: Record<string, string> = { auto_pass: '자동 검사 통과(사람 검증 전)', auto_fail: '자동 검사 실패', precondition_unmet: '전제 미충족(판정 불가)' };
const STATUS_ICON: Record<string, string> = { pass: 'PASS', fail: 'FAIL', review: '검토', na: '-' };
const ms = (n: number | null) => (n === null ? '미확인' : `${Math.round(n)}ms`);

export function toMarkdown(settings: RunSettings, records: readonly ScenarioRecord[], secrets: readonly string[]): string {
  const L: string[] = [];
  L.push(`# A-8 실서버 통합 검증 결과 (${settings.scenarioVersion})`, '', `> ${RUN_NOTE}`, '');
  L.push('## 실행 설정 (실행 전 기록)', '');
  L.push(`- 시각: ${settings.startedAt}`, `- 모드: ${settings.practiceMode ? '실습 모드' : '보안 검증 모드'} / 접근 제어: ${settings.authentication}`);
  L.push(`- 모델: ${settings.modelName}`);
  L.push(`- **적용된 프롬프트 버전: ${settings.promptVersion} (시스템 프롬프트 ${settings.systemPromptChars}자) / 인용 규격: ${settings.citationSpec} ${settings.citationFormat} / 필수 조건 검증: ${settings.requiredConditionPolicy} / 근거 보존 정책: ${settings.evidencePolicy} / 안전 근거 누락 시: ${settings.safetyOmission} / 반복: ${settings.repeat}회**`);
  const rq = settings.ragRequest;
  L.push(`- RAG 스트리밍 요청 값(실제 전송): temperature ${rq.temperature}, max_tokens ${rq.maxTokens}, stream ${rq.stream}, enable_thinking ${rq.enableThinkingSent === null ? '미전송' : rq.enableThinkingSent}, response_format ${rq.responseFormatSent ? '전송' : '미전송'}`);
  L.push(`- API 기본값(RAG 요청값 아님): temperature ${settings.apiDefaults.temperature}, max_tokens ${settings.apiDefaults.maxTokens}, response_format ${settings.apiDefaults.responseFormat}, enable_thinking ${settings.apiDefaults.enableThinking}`);
  L.push(`- 검색 설정: \`${JSON.stringify(settings.retrieval)}\``, `- 프롬프트 설정: \`${JSON.stringify(settings.prompt)}\``);
  L.push(`- 임베딩: ${settings.embedding.model} (revision ${settings.embedding.revision ?? '미확인'}, dtype ${settings.embedding.dtype ?? '미확인'})`);
  L.push(`- 데이터: ${settings.dataset}`, '- 요청 방식: 순차(동시 요청 없음)', '- 서버 주소·API 키는 기록하지 않는다.', '');
  L.push('## 요약', '', '| ID(반복) | 제목 | 경로 | 상태 | 생성 답변 자동 판정 | 필수 조건 | 최종 답변 | 첫 토큰 | 총 시간 | finish |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const { scenario: s, result: r, evaluation: e, repeatIndex } of records) {
    L.push(`| ${s.id}${settings.repeat > 1 ? `#${repeatIndex ?? 1}` : ''} | ${s.title} | ${e.path === 'llm' ? 'LLM 호출' : '프로그램 차단'} | ${r.state} | ${VERDICT_LABEL[e.autoVerdict]} | ${r.requiredConditions.status}/${r.requiredConditions.gate} | ${r.state === 'completed' ? (r.finalAnswer.kind === 'restricted' ? '제한(프로그램)' : '생성 답변') : '-'} | ${ms(r.timing.firstTokenMs)} | ${ms(r.timing.totalMs)} | ${r.finishReason ?? '-'} |`);
  }
  const fails = records.filter((x) => x.evaluation.autoVerdict === 'auto_fail').length;
  const unmet = records.filter((x) => x.evaluation.autoVerdict === 'precondition_unmet').length;
  L.push('', `자동 검사 실패 ${fails}건, 전제 미충족 ${unmet}건, 전체 ${records.length}건. 사람 검증은 모두 미완료(아래 체크리스트).`, '');
  L.push(...apiErrorSection(records), ...repeatSection(records));
  for (const { scenario: s, result: r, evaluation: e, repeatIndex } of records) {
    L.push(`## ${s.id}${settings.repeat > 1 ? `#${repeatIndex ?? 1}` : ''}. ${s.title}`, '', `- 제품: ${s.productId} / 유형: ${s.kind}`, `- 질문: ${s.question}`, `- 기대(실행 전 고정): ${s.expectedAnswer}`);
    L.push(`- 기대 근거 ID: ${s.expectedEvidenceIds.join(', ') || '없음'} / 기대 인용: ${s.expectedCitedIds.join(', ') || '없음'} / 인용 금지: ${s.forbiddenCitedIds.join(', ') || '없음'}`);
    L.push(`- 검색된 ID: ${(r.retrieval?.results.map((x) => x.chunkId) ?? []).join(', ') || '없음'} (상태 ${r.retrieval?.status ?? '검색 안 함'})`);
    L.push(`- 프롬프트에 들어간 ID: ${r.usedEvidenceIds.join(', ') || '없음'}${r.excludedEvidence.length ? ` / 제외: ${r.excludedEvidence.map((x) => `${x.chunkId}(${x.reason})`).join(', ')}` : ''}`);
    L.push(`- 유효 인용: ${r.citations.validIds.join(', ') || '없음'} / 무효: ${r.citations.invalid.map((x) => `${x.id}(${x.reason})`).join(', ') || '없음'} / 경고: ${r.warnings.map((w) => w.code).join(', ') || '없음'}`);
    const rc = r.requiredConditions;
    const cit = r.citations;
    L.push(`- 인용 규격 ${cit.spec}: 구형 ID ${cit.legacyIds.join(', ') || '없음'} / 형식 오류 마커 ${cit.malformedMarkers.map((m) => `${m.marker}(${m.reason})`).join(', ') || '없음'} / 중복 ${cit.duplicateIds.join(', ') || '없음'} / 일반 대괄호 ${cit.plainBrackets.join(' ') || '없음'} / 의미 검증 ${cit.semanticallyVerified}`);
    L.push(`- 출처(데이터셋 조회): ${r.citationSources.map((x) => `${x.chunkId}(${x.docTitle} · ${x.section})`).join(', ') || '없음'}`);
    L.push(`- 필수 조건 검증(프로그램 규칙): 상태 ${rc.status} / 게이트 ${rc.gate} / 스트리밍 정책 ${r.streamPolicy}${rc.results.length ? ` / ${rc.results.map((c) => `${c.chunkId}/${c.conditionId}=${c.status}(${c.reason})`).join('; ')}` : ''}`);
    L.push(`- 최종 제공 답변: ${r.state === 'completed' ? r.finalAnswer.kind : '해당 없음'}${r.finalAnswer.kind === 'restricted' ? ' — 제한 답변 제공은 모델 답변 성공이 아님' : ''}`);
    L.push(`- 응답 유형: ${r.responseType ?? '표시 없음'} / 상태 ${r.state} / ${e.llmCalled ? 'LLM 호출함' : 'LLM 호출 안 함'}`);
    L.push(`- 시간: 검색 ${ms(r.timing.retrievalMs)}, 첫 토큰 ${ms(r.timing.firstTokenMs)}, 생성 ${ms(r.timing.generationMs)}, 총 ${ms(r.timing.totalMs)}, finish ${r.finishReason ?? '-'}`, '');
    L.push('**생성 답변(모델 출력, 평가 대상)**', '', ...(r.answerText || r.userMessage || '(없음)').split('\n').map((x) => `> ${x}`), '');
    if (r.state === 'completed' && r.finalAnswer.kind === 'restricted') L.push('**최종 제공 답변(프로그램 제한 답변)**', '', ...r.finalAnswer.text.split('\n').map((x) => `> ${x}`), '');
    L.push('| 검사 | 종류 | 결과 | 상세 |', '|---|---|---|---|');
    for (const c of e.checks) L.push(`| ${c.label} | ${c.kind === 'auto' ? '자동' : '휴리스틱'} | ${STATUS_ICON[c.status]} | ${c.detail.replace(/\|/g, '/').replace(/\n/g, ' ')} |`);
    L.push('', `자동 판정: **${VERDICT_LABEL[e.autoVerdict]}**`);
    if (e.causes.length > 0) {
      L.push('', '실패 원인(1차 자동 분류, 사람이 확정):');
      for (const c of e.causes) L.push(`- [${c.stage}] ${c.detail}`);
    }
    if (e.lowOverlapSentences.length > 0) L.push('', '근거와 겹침이 낮은 문장(후보):', ...e.lowOverlapSentences.map((x) => `- ${x}`));
    L.push('', '사람 검증(미검증):', ...e.humanReview.map((h) => `- [ ] ${h.item}`), '');
  }
  return scrub(L.join('\n'), secrets);
}

/** API 오류는 답변 품질 검사 실패와 분리해 집계한다. */
function apiErrorSection(records: readonly ScenarioRecord[]): string[] {
  const llm = records.filter((x) => x.evaluation.llmCalled);
  const errs = llm.filter((x) => x.result.state === 'api_error' || x.result.state === 'interrupted');
  const L: string[] = ['## API 오류 집계 (답변 품질 실패와 별도)', '', `LLM 호출 ${llm.length}건 중 API 오류·중단 ${errs.length}건. 유효한 응답 ${llm.length - errs.length}건만 품질 비교 대상이다.`, ''];
  if (errs.length > 0) {
    L.push('| 시나리오 | 코드 | HTTP | 하위 원인(이름/코드) | 첫 토큰 전 실패 | 생성 호출 후 실패까지 | 직전 호출과의 간격 | 호출 순번 |', '|---|---|---|---|---|---|---|---|');
    for (const x of errs) {
      const d = x.diagnostics;
      const c = d?.causeInfo;
      L.push(`| ${x.scenario.id}${x.repeatIndex && x.repeatIndex > 1 ? `#${x.repeatIndex}` : ''} | ${x.result.error?.code ?? x.result.state} | ${x.result.error?.status ?? '없음'} | ${c ? `${c.name ?? '-'}/${c.code ?? '-'}${c.nestedCode ? `/${c.nestedCode}` : ''}` : '미기록'} | ${d ? (d.firstTokenReceived ? '아니오(토큰 수신 후)' : '예') : '미기록'} | ${d?.generationMs === null || d?.generationMs === undefined ? '미확인' : `${Math.round(d.generationMs * 10) / 10}ms`} | ${d?.sincePrevLlmCallEndMs === null || d?.sincePrevLlmCallEndMs === undefined ? '-' : `${Math.round(d.sincePrevLlmCallEndMs)}ms`} | ${d?.llmCallIndex ?? '-'} |`);
    }
    L.push('', '확인된 것은 위 표의 관측값뿐이다. 원인(터널·연결 재사용·프록시 등)은 가설이며 이 기록만으로 확정하지 않는다.');
  }
  return [...L, ''];
}

/** 같은 시나리오를 여러 번 실행했을 때의 요약(유효 응답만 비교, API 실패 횟수 병기). temperature 0이 동일 출력을 보장한다고 가정하지 않는다. */
function repeatSection(records: readonly ScenarioRecord[]): string[] {
  const ids = [...new Set(records.map((x) => x.scenario.id))].filter((id) => records.filter((x) => x.scenario.id === id).length > 1);
  if (ids.length === 0) return [];
  const L: string[] = ['## 반복 실행 요약 (유효한 응답만 품질 비교)', ''];
  for (const id of ids) {
    const rs = records.filter((x) => x.scenario.id === id);
    const ok = rs.filter((x) => x.result.state === 'completed');
    const apiFail = rs.length - ok.length;
    const texts = new Set(ok.map((x) => x.result.rawAnswerText));
    L.push(`### ${id}`, '', `- 실행 ${rs.length}회: 유효 응답 ${ok.length}회, API 오류·중단 ${apiFail}회`, `- 서로 다른 응답 본문 ${texts.size}개(유효 응답 중) — temperature 0이어도 동일 출력은 보장되지 않는다`);
    if (ok.length > 0) {
      L.push('', '| 반복 | 기대 사실(키워드) | 유효 인용 | 무효 인용 | 응답 유형 | 겹침 낮은 문장 | 첫 토큰 | 총 시간 | 자동 판정 |', '|---|---|---|---|---|---|---|---|---|');
      for (const x of ok) {
        const facts = x.evaluation.checks.filter((c) => c.id.startsWith('fact:'));
        L.push(`| ${x.repeatIndex ?? 1} | ${facts.map((c) => `${c.label.replace('기대 사실 포함(키워드): ', '')} ${c.status === 'pass' ? 'O' : 'X'}`).join(', ') || '-'} | ${x.result.citations.validIds.join(', ') || '-'} | ${x.result.citations.invalid.map((i) => i.id).join(', ') || '-'} | ${x.result.responseType ?? '없음'} | ${x.evaluation.lowOverlapSentences.length} | ${x.result.timing.firstTokenMs === null ? '-' : `${Math.round(x.result.timing.firstTokenMs)}ms`} | ${Math.round(x.result.timing.totalMs)}ms | ${x.evaluation.autoVerdict} |`);
      }
    }
    L.push('', '사람 확인(미검증): 조건과 행동의 의미적 연결 / 정확한 제품 정보 / 근거에 없는 정보 추가 여부', '');
  }
  return L;
}

/** RAG 스트리밍 요청에 실제로 실리는 필드를 요청 본문 생성기(buildChatBody)로 계산한다. 값에 비밀은 없다. */
export function computeRagRequest(apiCfg: ApiClientConfig, maxOutputTokens: number): RunSettings['ragRequest'] {
  const body = buildChatBody(apiCfg, [{ role: 'user', content: '' }], { stream: true, json: false, maxTokens: maxOutputTokens });
  const kw = body.chat_template_kwargs as { enable_thinking?: boolean } | undefined;
  return { temperature: body.temperature as number, maxTokens: body.max_tokens as number, stream: body.stream === true, enableThinkingSent: kw && typeof kw.enable_thinking === 'boolean' ? kw.enable_thinking : null, responseFormatSent: 'response_format' in body };
}
