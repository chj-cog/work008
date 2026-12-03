/**
 * RAG 답변 서비스: 질문·제품 확인 → 지원 상태 검사 → 검색(기존 RetrievalService) → 검색 상태 확인 → 근거 선택
 * → 프롬프트 조립 → 생성(기존 ChatClient 스트리밍) → 인용 검증 → 구조화된 결과.
 *
 * 세 가지 판단을 구분한다 (docs/rag.md §13):
 *  ① 검색 후보 제외 기준(retrieval.similarityThreshold) — 검색 단계, 후보를 융합 입력에서 뺀다.
 *  ② 근거 부족 경고 기준(retrieval.weakEvidenceThreshold) — 검색이 weak_evidence 경고를 붙인다. LLM 호출을 막지 않는다.
 *  ③ 답변 가능 여부 — 이 서비스가 정한다: 지원 제품·질문·검색 결과·사용 가능한 근거가 있으면 LLM을 호출하고,
 *     근거가 질문에 답하는지의 최종 판단은 모델 응답(응답 유형)과 이후 평가(A-10)가 한다.
 * 검색·API 모듈을 다시 구현하지 않는다.
 */
import type { ChatClient, LlmMessage } from '../api/client';
import { ApiError } from '../api/errors';
import type { PromptConfig, RetrievalConfig } from '../config';
import { citationSpecOf, getPromptTemplate, validatePromptTemplate, type PromptTemplate } from '../prompts';
import type { Eligibility, RetrievalResult, SearchOptions } from '../retrieval';
import type { Chunk, MessageStatus, Product } from '../types';
import { evaluateRequiredConditions, emptyReport, type RequiredConditionReport } from './conditions';
import { expandRequired, findMissingRequired, makeUsage, selectEvidence, trimHistory } from './context';
import { buildFinalAnswer, streamPolicyFor, type FinalAnswer, type StreamPolicy } from './safetyDelivery';
import { formatEvidenceItem } from './evidence';
import { buildCitationSources, citationFormatFor, stripUnverifiedUrls, verifyCitations } from './citations';
import { DefaultPromptBuilder } from './promptBuilder';
import { ResponseTagFilter } from './responseTag';
import type {
  AnswerState,
  CitationReport,
  ContextUsage,
  EvidenceItem,
  ExcludedEvidence,
  GenerationResult,
  GenerationStage,
  GenerationWarning,
  HistoryTurn,
  SerializedError,
} from './types';

export interface RetrievalSearcher {
  search(productId: string, query: string, options?: SearchOptions): Promise<RetrievalResult>;
}

export interface RagServiceDeps {
  products: readonly Product[];
  chunks: readonly Chunk[];
  retrieval: RetrievalSearcher;
  /** 스트리밍 호출만 사용한다 (기존 ChatClient) */
  client: Pick<ChatClient, 'streamChatResult'>;
  prompt: PromptConfig;
  /** 결과에 기록할 검색 설정(기본값). searchOptions가 덮어쓴 값은 반영된다. */
  retrievalConfig: RetrievalConfig;
  /** 평가 실험에서 프롬프트를 교체할 때 사용. 없으면 prompt.promptVersion의 템플릿 */
  template?: PromptTemplate;
  searchOptions?: SearchOptions;
  /** 개발 하니스 전용 검색 자격(기본 public). RetrievalService와 같은 값을 줘야 한다. */
  eligibility?: Eligibility;
  /** 필수 조건 검증(E4). enforce(기본): 안전 조건 실패 시 생성 답변을 제공하지 않는다. off: 검증하지 않는다(실험·비교용) */
  conditionPolicy?: 'enforce' | 'off';
  /** 요청한 모델 이름(비밀 아님). 결과에 기록 */
  modelName?: string | null;
  /** 생성 temperature 덮어쓰기(없으면 API 설정 기본값) */
  temperature?: number;
  newId?: () => string;
  now?: () => Date;
  clock?: () => number;
}

export interface AskRequest {
  productId: string | null | undefined;
  question: string;
  history?: readonly HistoryTurn[];
  signal?: AbortSignal;
  messageId?: string;
}

export interface AskHandlers {
  /** 검색·프롬프트 조립·생성·검증 단계 알림 (UI에서 단계를 구분해 표시) */
  onStage?: (stage: GenerationStage) => void;
  /**
   * 사용자에게 보일 텍스트 조각(응답 유형 표시 제외). 스트리밍 중 텍스트에는 아직 검증되지 않은 인용이 있을 수 있으므로,
   * 완료 후에는 결과의 answerText로 교체해야 한다.
   */
  onText?: (delta: string, fullText: string) => void;
  /** 생성 시작 전에 전달 방식을 알린다. hold_until_verified이면 onText는 호출되지 않고 검증 후 onFinalAnswer로 전달된다. */
  onStreamPolicy?: (policy: StreamPolicy) => void;
  /** 검증을 마친 최종 제공 답변(LLM 답변이 있을 때). 안전 답변은 이 값만 표시한다. */
  onFinalAnswer?: (finalAnswer: FinalAnswer) => void;
}

const NO_FINAL: FinalAnswer = { kind: 'generated', text: '', reason: null, excerpts: [], failedConditions: [] };

const EMPTY_CITATIONS: CitationReport = { spec: 'legacy', legacyIds: [], malformedMarkers: [], duplicateIds: [], status: 'not_checked', validIds: [], invalid: [], plainBrackets: [], malformedIds: [], semanticallyVerified: false };

const MESSAGE_STATUS: Record<AnswerState, MessageStatus> = {
  no_product: 'error',
  unsupported_product: 'complete',
  empty_question: 'error',
  question_too_long: 'error',
  retrieval_error: 'error',
  no_results: 'complete',
  context_overflow: 'complete',
  api_error: 'error',
  cancelled: 'cancelled',
  interrupted: 'incomplete',
  completed: 'complete',
};

function serializeError(e: ApiError): SerializedError {
  // ApiError의 message·detail·hint는 이미 키·민감 정보가 제거되어 있다. cause·stack은 담지 않는다.
  return { code: e.code, message: e.message, status: e.status, hint: e.hint, retryable: e.retryable, causeInfo: e.causeInfo };
}

let idCounter = 0;
function defaultId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  idCounter += 1;
  return `msg-${Date.now().toString(36)}-${idCounter}`;
}

export class RagService {
  private readonly template: PromptTemplate;
  private readonly builder: DefaultPromptBuilder;
  private readonly chunkById: Map<string, Chunk>;
  private readonly productById: Map<string, Product>;
  private readonly clock: () => number;

  constructor(private readonly deps: RagServiceDeps) {
    const template = deps.template ?? getPromptTemplate(deps.prompt.promptVersion);
    if (!template) throw new Error(`알 수 없는 프롬프트 버전입니다: ${deps.prompt.promptVersion}`);
    const problems = validatePromptTemplate(template);
    if (problems.length > 0) throw new Error(`프롬프트 템플릿이 올바르지 않습니다: ${problems.join('; ')}`);
    this.template = template;
    this.builder = new DefaultPromptBuilder(template, deps.prompt);
    this.chunkById = new Map(deps.chunks.map((c) => [c.id, c]));
    this.productById = new Map(deps.products.map((p) => [p.id, p]));
    this.clock = deps.clock ?? (() => performance.now());
  }

  get promptVersion(): string {
    return this.template.id;
  }

  async ask(req: AskRequest, handlers: AskHandlers = {}): Promise<GenerationResult> {
    const { deps } = this;
    const t0 = this.clock();
    const messageId = req.messageId ?? (deps.newId ?? defaultId)();
    const question = typeof req.question === 'string' ? req.question : '';
    const productId = req.productId && req.productId.trim().length > 0 ? req.productId : null;

    const retrievalSettings = {
      mode: deps.searchOptions?.mode ?? deps.retrievalConfig.mode,
      vectorTopK: deps.searchOptions?.vectorTopK ?? deps.retrievalConfig.vectorTopK,
      bm25TopK: deps.searchOptions?.bm25TopK ?? deps.retrievalConfig.bm25TopK,
      finalTopK: deps.searchOptions?.finalTopK ?? deps.retrievalConfig.finalTopK,
      similarityThreshold: deps.searchOptions?.similarityThreshold ?? deps.retrievalConfig.similarityThreshold,
      weakEvidenceThreshold: deps.searchOptions?.weakEvidenceThreshold ?? deps.retrievalConfig.weakEvidenceThreshold,
      rrfK: deps.searchOptions?.rrfK ?? deps.retrievalConfig.fusion.k,
      modelFilter: deps.searchOptions?.modelFilter ?? deps.retrievalConfig.modelFilter,
    };

    // 모든 반환 경로가 같은 모양의 결과를 만들도록 기본값을 한 곳에서 채운다.
    const make = (state: AnswerState, patch: Partial<GenerationResult> = {}): GenerationResult => ({
      messageId,
      productId,
      question,
      answerText: '',
      finalAnswer: NO_FINAL,
      requiredConditions: emptyReport(),
      streamPolicy: 'immediate',
      rawAnswerText: '',
      state,
      messageStatus: MESSAGE_STATUS[state],
      responseType: null,
      textComplete: false,
      userMessage: null,
      retrieval: null,
      evidence: [],
      usedEvidenceIds: [],
      excludedEvidence: [],
      citations: EMPTY_CITATIONS,
      citationSources: [],
      weakEvidenceWarning: { active: false, codes: [] },
      warnings: [],
      retrievalWarnings: [],
      promptVersion: this.template.id,
      retrievalSettings,
      model: { requested: deps.modelName ?? null, reported: null },
      context: null,
      timing: { totalMs: this.clock() - t0, retrievalMs: null, generationMs: null, firstTokenMs: null },
      finishReason: null,
      usage: null,
      error: null,
      cancelledByClient: false,
      createdAt: (deps.now ?? (() => new Date()))().toISOString(),
      ...patch,
    });
    const stage = (s: GenerationStage) => handlers.onStage?.(s);
    const done = (r: GenerationResult): GenerationResult => {
      r.timing.totalMs = this.clock() - t0;
      stage('done');
      return r;
    };

    // 1) 질문·제품 확인
    stage('validating');
    if (productId === null) return done(make('no_product', { userMessage: '제품을 먼저 선택해 주세요.' }));
    if (question.trim().length === 0) return done(make('empty_question', { userMessage: '질문을 입력해 주세요.' }));
    if (question.length > deps.prompt.maxQuestionChars) {
      return done(make('question_too_long', { userMessage: `질문이 너무 깁니다(최대 ${deps.prompt.maxQuestionChars}자).` }));
    }

    // 2) 지원 상태 검사 — 지원하지 않는 제품은 검색도 LLM 호출도 하지 않는다.
    const product = this.productById.get(productId);
    if (!product) return done(make('unsupported_product', { userMessage: '등록되지 않은 제품입니다.', error: { code: 'unknown_product', message: '등록되지 않은 제품', status: null, hint: null, retryable: false } }));
    if (product.supportStatus !== 'supported') {
      const base = product.supportStatus === 'planned' ? '이 제품은 아직 지원 예정이라 답변할 수 없습니다.' : '이 제품은 현재 준비 중이라 답변할 수 없습니다.';
      return done(make('unsupported_product', { userMessage: product.statusNote ? `${base} ${product.statusNote}` : base }));
    }
    if (req.signal?.aborted) return done(make('cancelled', { cancelledByClient: true, userMessage: '요청을 취소했습니다.' }));

    // 3) 검색 (기존 검색 서비스)
    stage('retrieving');
    const tr0 = this.clock();
    let retrieval: RetrievalResult;
    try {
      retrieval = await deps.retrieval.search(productId, question, deps.searchOptions);
    } catch {
      return done(
        make('retrieval_error', {
          userMessage: '자료 검색 중 오류가 발생해 답변을 만들 수 없습니다. 자료가 부족한 것이 아니라 시스템 오류입니다. 잠시 후 다시 시도해 주세요.',
          error: { code: 'retrieval_exception', message: '검색 중 예기치 못한 오류가 발생했습니다.', status: null, hint: null, retryable: true },
          timing: { totalMs: 0, retrievalMs: this.clock() - tr0, generationMs: null, firstTokenMs: null },
        }),
      );
    }
    const retrievalMs = this.clock() - tr0;
    const withRetrieval = {
      retrieval,
      retrievalWarnings: retrieval.warnings,
      timing: { totalMs: 0, retrievalMs, generationMs: null, firstTokenMs: null },
    };
    if (req.signal?.aborted) return done(make('cancelled', { ...withRetrieval, cancelledByClient: true, userMessage: '요청을 취소했습니다.' }));

    // 4) 검색 상태 확인 — 검색 오류를 근거 부족으로 취급하지 않는다.
    if (retrieval.status === 'unsupported_product') {
      return done(make('unsupported_product', { ...withRetrieval, userMessage: retrieval.message }));
    }
    if (retrieval.status === 'data_error' || retrieval.status === 'embedding_error') {
      return done(
        make('retrieval_error', {
          ...withRetrieval,
          userMessage: '자료 검색 중 오류가 발생해 답변을 만들 수 없습니다. 자료가 부족한 것이 아니라 시스템 오류입니다.',
          error: { code: retrieval.reason ?? retrieval.status, message: retrieval.message, status: null, hint: null, retryable: retrieval.status === 'embedding_error' },
        }),
      );
    }
    const noResultsMessage = '제공된 매뉴얼 자료에서 질문과 관련된 내용을 찾지 못해 확인할 수 없습니다. 질문을 바꿔 보거나 제조사 공식 지원에 문의해 주세요.';
    if (retrieval.status === 'no_results' || retrieval.results.length === 0) {
      return done(make('no_results', { ...withRetrieval, userMessage: noResultsMessage }));
    }
    const weak = retrieval.status === 'weak_evidence';
    const weakCodes = weak ? retrieval.warnings.map((w) => w.code) : [];

    // 5) 근거 선택 + 6) 프롬프트 조립 (설정 한도 안에서)
    stage('building_prompt');
    const cfg = deps.prompt;
    const sumChars = (msgs: readonly LlmMessage[]) => msgs.reduce((n, m) => n + m.content.length, 0);
    const itemChars = (item: EvidenceItem) => formatEvidenceItem(item, this.template, cfg).length + 1;
    const fullHistory = trimHistory(req.history ?? [], cfg.history);
    let history = fullHistory;
    const fixed = (h: readonly LlmMessage[]) => sumChars(this.builder.build({ product, question, evidence: [], history: h, weakEvidence: weak }));
    const results = expandRequired(retrieval.results, this.chunkById, productId);
    let selection = selectEvidence({ results, productId, product, chunkById: this.chunkById, cfg, template: this.template, fixedChars: fixed(history), itemChars, eligibility: deps.eligibility });
    // 입력 예산이 부족하면 오래된 대화 기록부터 버린다(근거가 우선).
    const missingRequired = () => findMissingRequired(selection.selected, this.chunkById);
    while ((selection.selected.length === 0 || selection.blockedBy.length > 0 || missingRequired().length > 0) && history.length > 0) {
      history = history.slice(2);
      selection = selectEvidence({ results, productId, product, chunkById: this.chunkById, cfg, template: this.template, fixedChars: fixed(history), itemChars, eligibility: deps.eligibility });
    }
    const excluded: ExcludedEvidence[] = selection.excluded;
    // 안전 관련 가능성이 있는 상위 근거를 예산 때문에 담지 못하면 불완전한 근거로 답하지 않는다(whole_chunk + block).
    if (selection.blockedBy.length > 0) {
      return done(
        make('context_overflow', {
          ...withRetrieval,
          excludedEvidence: excluded,
          userMessage: '안전과 관련될 수 있는 근거를 모델 입력 한도 안에 모두 담을 수 없어 불완전한 근거로 답하지 않습니다. 제조사 공식 지원 또는 원문 설명서를 확인해 주세요.',
        }),
      );
    }
    // 함께 전달해야 하는 근거(requires)를 담지 못하면 필수 조건이 빠진 근거로 답하지 않는다.
    const lacking = missingRequired();
    if (lacking.length > 0) {
      return done(
        make('context_overflow', {
          ...withRetrieval,
          excludedEvidence: excluded,
          userMessage: `함께 제공해야 하는 필수 근거(${[...new Set(lacking.map((l) => l.requiredId))].join(', ')})를 모델 입력에 담을 수 없어 불완전한 근거로 답하지 않습니다. 제조사 공식 지원 또는 원문 설명서를 확인해 주세요.`,
        }),
      );
    }
    if (selection.selected.length === 0) {
      const overflow = excluded.some((e) => e.reason === 'over_input_budget');
      return done(
        make(overflow ? 'context_overflow' : 'no_results', {
          ...withRetrieval,
          excludedEvidence: excluded,
          userMessage: overflow ? '질문과 근거를 모델 입력 한도 안에 담을 수 없어 답변을 만들 수 없습니다. 질문을 줄여 주세요.' : noResultsMessage,
        }),
      );
    }
    const evidence = selection.selected;
    const evidenceChunks = evidence.map((e) => this.chunkById.get(e.chunkId)).filter((c): c is Chunk => c !== undefined);
    const enforce = (deps.conditionPolicy ?? 'enforce') === 'enforce';
    const streamPolicy: StreamPolicy = enforce ? streamPolicyFor(evidenceChunks) : 'immediate';
    const messages = this.builder.build({ product, question, evidence, history, weakEvidence: weak });
    const context: ContextUsage = makeUsage({
      inputChars: sumChars(messages),
      cfg,
      historyKept: history.length,
      historyDropped: fullHistory.length - history.length,
      selected: evidence,
    });

    // 7) 생성 (기존 ChatClient 스트리밍) + 8) 스트리밍 처리
    stage('generating');
    handlers.onStreamPolicy?.(streamPolicy);
    const hold = streamPolicy === 'hold_until_verified';
    const tg0 = this.clock();
    const filter = new ResponseTagFilter();
    const sr = await deps.client.streamChatResult(
      messages,
      { maxTokens: cfg.maxOutputTokens, ...(deps.temperature !== undefined ? { temperature: deps.temperature } : {}), ...(req.signal ? { signal: req.signal } : {}) },
      (delta) => {
        const shown = filter.push(delta);
        if (shown.length > 0 && !hold) handlers.onText?.(shown, filter.text);
      },
    );
    const tail = filter.finish();
    if (tail.length > 0 && !hold) handlers.onText?.(tail, filter.text);
    const generationMs = this.clock() - tg0;

    let error: ApiError | null = sr.error;
    let state: AnswerState;
    if (error) {
      state = error.code === 'aborted' || sr.cancelledByClient ? 'cancelled' : filter.text.length > 0 ? 'interrupted' : 'api_error';
    } else if (!sr.completed) {
      error = new ApiError('stream_interrupted', '응답 스트림이 정상적으로 끝나지 않았습니다.');
      state = filter.text.length > 0 ? 'interrupted' : 'api_error';
    } else if (filter.text.trim().length === 0) {
      error = new ApiError('empty_response', '답변 본문이 비어 있습니다.', { hint: 'reasoning만 생성되었거나 서버가 빈 응답을 보냈습니다.' });
      state = 'api_error';
    } else {
      state = 'completed';
    }
    const finishReason = sr.metrics.finishReason;
    const textComplete = state === 'completed' && finishReason !== 'length';

    // 9) 인용 검증 (ID 유효성만 — 의미적 근거성은 A-10)
    stage('verifying');
    const rawAnswerText = filter.text;
    const retrievedIds = new Set(retrieval.results.map((r) => r.chunkId));
    const verified = verifyCitations({
      text: rawAnswerText,
      format: citationFormatFor(citationSpecOf(this.template), cfg.citationFormat),
      spec: citationSpecOf(this.template),
      promptEvidence: evidence,
      retrievedIds,
      chunkById: this.chunkById,
      productId,
      textComplete,
    });
    const urlResult = stripUnverifiedUrls(verified.sanitizedText, new Set(evidence.map((e) => e.sourceUrl)));
    const answerText = urlResult.text;
    const citationSources = buildCitationSources(verified.report.validIds, this.chunkById, product, productId);

    // 10) 필수 조건 검증(생성 후 독립 검증) → 최종 제공 답변
    const checkable = state === 'completed' && textComplete;
    const report: RequiredConditionReport = enforce ? evaluateRequiredConditions({ question, answerText, evidenceChunks, checkable }) : emptyReport();
    const finalAnswer: FinalAnswer = enforce ? buildFinalAnswer({ generatedText: answerText, report, chunkById: this.chunkById, productId, holdStream: hold, checkable }) : { ...NO_FINAL, text: answerText };
    handlers.onFinalAnswer?.(finalAnswer);

    const warnings: GenerationWarning[] = [];
    if (finalAnswer.kind === 'restricted') warnings.push({ code: 'SAFETY_ANSWER_RESTRICTED', message: '안전 관련 필수 조건을 확인하지 못해 생성된 답변을 제공하지 않았습니다.' });
    else if (report.results.some((r) => !r.safety && (r.status === 'missing' || r.status === 'conflicting' || r.status === 'uncertain'))) warnings.push({ code: 'REQUIRED_CONDITION_UNMET', message: '답변이 근거의 필수 조건을 충족했는지 확인하지 못했습니다.' });
    if (weak) warnings.push({ code: 'WEAK_EVIDENCE', message: '검색 결과가 질문과 직접 관련 있는지 확실하지 않습니다(근거 부족 가능성).' });
    const type = filter.type;
    if (state === 'completed' && type === null) warnings.push({ code: 'RESPONSE_TYPE_MISSING', message: '모델이 응답 유형을 표시하지 않았거나 알 수 없는 값을 썼습니다.' });
    const cit = verified.report;
    const noCitationExpected = type === 'no_evidence' || type === 'safety_refusal';
    if (cit.status === 'missing' && !noCitationExpected) warnings.push({ code: 'CITATION_MISSING', message: '답변에 근거 인용이 없습니다.' });
    if (cit.status === 'all_invalid') warnings.push({ code: 'NO_VALID_CITATION', message: '답변의 인용이 모두 유효하지 않습니다.' });
    if (cit.malformedMarkers.length > 0) warnings.push({ code: 'CITATION_MALFORMED', message: `잘못된 형식의 인용 마커 ${cit.malformedMarkers.length}개를 출처로 인정하지 않고 표시에서 제거했습니다.` });
    if (cit.legacyIds.length > 0) warnings.push({ code: 'CITATION_LEGACY_FORMAT', message: `구형 형식([청크ID])의 인용 ${cit.legacyIds.length}개는 출처로 인정하지 않습니다(${cit.legacyIds.join(', ')}).` });
    if (cit.invalid.length > 0) warnings.push({ code: 'CITATION_INVALID', message: `유효하지 않은 인용 ${cit.invalid.length}개를 표시에서 제거했습니다.` });
    if (urlResult.removed > 0) warnings.push({ code: 'UNVERIFIED_URL', message: `검증되지 않은 링크 ${urlResult.removed}개를 제거했습니다. 출처 링크는 근거 목록에서 확인하세요.` });
    if (state === 'completed' && finishReason === 'length') warnings.push({ code: 'OUTPUT_TRUNCATED', message: '최대 생성 길이에 도달해 답변이 잘렸을 수 있습니다.' });
    if (cfg.evidencePolicy === 'whole_chunk' && selection.omittedRisk.length > 0) warnings.push({ code: 'SAFETY_EVIDENCE_OMITTED', message: `안전과 관련될 수 있는 근거 ${selection.omittedRisk.length}개를 길이·개수 제한으로 프롬프트에 담지 못했습니다(${selection.omittedRisk.map((e) => e.chunkId).join(', ')}).` });
    if (context.truncatedEvidenceIds.length > 0) warnings.push({ code: 'EVIDENCE_TRUNCATED', message: '길이 제한으로 일부 근거 문장이 생략되었습니다(안전·수치 문장은 보존).' });
    if (!textComplete && rawAnswerText.length > 0) warnings.push({ code: 'PARTIAL_TEXT', message: '완료되지 않은 부분 답변입니다.' });

    const userMessageByState: Partial<Record<AnswerState, string>> = {
      cancelled: '답변 생성을 취소했습니다. 받은 내용까지만 표시됩니다.',
      interrupted: '답변이 중간에 끊겼습니다. 표시된 내용은 불완전합니다.',
      api_error: `답변 서버 호출에 실패했습니다.${error?.hint ? ` ${error.hint}` : ''}`,
    };

    return done(
      make(state, {
        ...withRetrieval,
        answerText,
        finalAnswer,
        requiredConditions: report,
        streamPolicy,
        rawAnswerText,
        responseType: type,
        textComplete,
        userMessage: userMessageByState[state] ?? null,
        evidence,
        usedEvidenceIds: evidence.map((e) => e.chunkId),
        excludedEvidence: excluded,
        citations: cit,
        citationSources,
        weakEvidenceWarning: { active: weak, codes: weakCodes },
        warnings,
        model: { requested: deps.modelName ?? null, reported: sr.metrics.model },
        context,
        timing: { totalMs: 0, retrievalMs, generationMs, firstTokenMs: sr.metrics.firstTokenMs },
        finishReason,
        usage: sr.metrics.usage,
        error: error ? serializeError(error) : null,
        cancelledByClient: sr.cancelledByClient || error?.code === 'aborted',
      }),
    );
  }
}
