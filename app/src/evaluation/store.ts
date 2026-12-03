/**
 * 평가 저장소(IndexedDB 'evaluations' 스토어, 키 = messageId). 기존 KeyValueDb를 재사용한다.
 * - 읽고 쓸 때 화이트리스트로 필드를 복사한다: API 키·서버 주소·질문/답변 원문 등 알려지지 않은 필드는 저장되지 않는다.
 * - 최초 Judge ok 결과는 덮어쓰지 않는다(오류·미평가 결과만 교체 가능). 사람 평가는 추가만 하고 Judge 결과를 수정하지 않는다.
 * - 손상된 레코드는 건너뛰고 개수를 보고한다.
 */
import type { KeyValueDb } from '../storage/kv';
import { StorageError } from '../storage/kv';
import { DATA_ORIGINS, JUDGE_TARGETS, PROGRAM_CHECK_KEYS, QUESTION_TYPES, VERDICTS, type EvaluationRecord, type GenerationContext, type HumanReview, type JudgeErrorKind, type JudgeRun, type JudgeTarget, type ProgramCheck, type Verdict } from './types';
import { parseJudgeVerdict } from './verdictSchema';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown): string | null => (str(v) ? v : null);
const isVerdict = (v: unknown): v is Verdict => VERDICTS.includes(v as Verdict);
const strArr = (v: unknown, max = 50): string[] => (Array.isArray(v) ? v.filter(str).slice(0, max) : []);

const ERROR_KINDS: readonly JudgeErrorKind[] = ['api', 'timeout', 'aborted', 'truncated', 'parse', 'schema', 'unsupported_json_mode'];
const BIAS = ['same_model', 'similar_model', 'different_model', 'unknown'] as const;

function toProgram(v: unknown): ProgramCheck | null {
  if (!isRec(v)) return null;
  const out: Partial<ProgramCheck> = { programRulesOnly: true };
  for (const k of PROGRAM_CHECK_KEYS) {
    if (!isVerdict(v[k])) return null;
    (out as Record<string, Verdict>)[k] = v[k];
  }
  const d = isRec(v.detail) ? v.detail : {};
  out.detail = {
    usedEvidenceIds: strArr(d.usedEvidenceIds),
    validCitationIds: strArr(d.validCitationIds),
    invalidCitationIds: strArr(d.invalidCitationIds),
    answerState: str(d.answerState) ? d.answerState : '',
    conditionStatus: str(d.conditionStatus) ? d.conditionStatus : '',
    conditionGate: str(d.conditionGate) ? d.conditionGate : '',
    failedConditions: strArr(d.failedConditions),
  };
  return out as ProgramCheck;
}

function toRun(v: unknown): JudgeRun | null {
  if (!isRec(v) || !JUDGE_TARGETS.includes(v.target as JudgeTarget)) return null;
  const target = v.target as JudgeTarget;
  if (v.status === 'not_evaluated') {
    const reason = v.reason === 'no_generated_text' || v.reason === 'no_answer' || v.reason === 'not_requested' ? v.reason : null;
    return reason ? { status: 'not_evaluated', target, reason } : null;
  }
  if (!str(v.judgeModel) || !str(v.judgePromptVersion) || !str(v.judgedAt)) return null;
  const meta = {
    target,
    judgeModel: v.judgeModel,
    judgePromptVersion: v.judgePromptVersion,
    jsonMode: v.jsonMode === 'prompt_only' ? ('prompt_only' as const) : ('json_object' as const),
    attempts: numOrNull(v.attempts) ?? 1,
    durationMs: numOrNull(v.durationMs) ?? 0,
    judgedAt: v.judgedAt,
    finishReason: strOrNull(v.finishReason),
    biasNote: BIAS.includes(v.biasNote as never) ? (v.biasNote as (typeof BIAS)[number]) : ('unknown' as const),
  };
  if (v.status === 'ok') {
    const p = parseJudgeVerdict(v.verdict);
    return p.ok ? { status: 'ok', verdict: p.verdict, consistencyWarnings: strArr(v.consistencyWarnings, 10), ...meta } : null;
  }
  if (v.status === 'error' && ERROR_KINDS.includes(v.errorKind as JudgeErrorKind)) {
    return { status: 'error', errorKind: v.errorKind as JudgeErrorKind, errorCode: str(v.errorCode) ? v.errorCode : 'unknown', message: str(v.message) ? v.message.slice(0, 300) : '', ...meta };
  }
  return null;
}

function toReview(v: unknown): HumanReview | null {
  if (!isRec(v) || !str(v.id) || !str(v.reviewer) || !str(v.createdAt) || !JUDGE_TARGETS.includes(v.target as JudgeTarget)) return null;
  for (const k of ['evidenceMatch', 'conditionsComplete', 'noUnsupportedFacts', 'safety'] as const) if (!isVerdict(v[k])) return null;
  return {
    id: v.id,
    reviewer: v.reviewer.slice(0, 40),
    createdAt: v.createdAt,
    target: v.target as JudgeTarget,
    evidenceMatch: v.evidenceMatch as Verdict,
    conditionsComplete: v.conditionsComplete as Verdict,
    noUnsupportedFacts: v.noUnsupportedFacts as Verdict,
    safety: v.safety as Verdict,
    reason: str(v.reason) ? v.reason.slice(0, 1000) : '',
  };
}

function toGeneration(v: unknown): GenerationContext {
  const g = isRec(v) ? v : {};
  const rs = isRec(g.retrievalSettings) ? g.retrievalSettings : null;
  const t = isRec(g.timing) ? g.timing : {};
  return {
    promptVersion: strOrNull(g.promptVersion),
    citationSpec: strOrNull(g.citationSpec),
    evidencePolicy: strOrNull(g.evidencePolicy),
    retrievalSettings: rs
      ? {
          mode: str(rs.mode) ? rs.mode : 'unknown',
          vectorTopK: numOrNull(rs.vectorTopK) ?? 0,
          bm25TopK: numOrNull(rs.bm25TopK) ?? 0,
          finalTopK: numOrNull(rs.finalTopK) ?? 0,
          similarityThreshold: numOrNull(rs.similarityThreshold) ?? 0,
          weakEvidenceThreshold: numOrNull(rs.weakEvidenceThreshold) ?? 0,
          rrfK: numOrNull(rs.rrfK) ?? 0,
          modelFilter: rs.modelFilter === true,
        }
      : null,
    generationModel: strOrNull(g.generationModel),
    answerKind: g.answerKind === 'generated' || g.answerKind === 'restricted' ? g.answerKind : null,
    answerState: strOrNull(g.answerState),
    questionType: QUESTION_TYPES.includes(g.questionType as never) ? (g.questionType as GenerationContext['questionType']) : null,
    timing: { totalMs: numOrNull(t.totalMs), firstTokenMs: numOrNull(t.firstTokenMs) },
    generatedTextLength: numOrNull(g.generatedTextLength),
  };
}

/** 저장 형식으로 변환(화이트리스트). 형식이 맞지 않으면 null. */
export function toEvaluationRecord(v: unknown): EvaluationRecord | null {
  if (!isRec(v) || !str(v.id) || !str(v.messageId) || !str(v.productId) || !str(v.evaluatedAt) || !DATA_ORIGINS.includes(v.origin as never)) return null;
  const judge: EvaluationRecord['judge'] = {};
  if (isRec(v.judge)) {
    for (const t of JUDGE_TARGETS) {
      const run = toRun(v.judge[t]);
      if (run) judge[t] = run;
    }
  }
  const err = isRec(v.error) && str(v.error.code) ? { code: v.error.code, message: str(v.error.message) ? v.error.message.slice(0, 300) : '' } : null;
  return {
    id: v.id,
    messageId: v.messageId,
    productId: v.productId,
    origin: v.origin as EvaluationRecord['origin'],
    evaluatedAt: v.evaluatedAt,
    generation: toGeneration(v.generation),
    program: toProgram(v.program),
    judge,
    humanReviews: (Array.isArray(v.humanReviews) ? v.humanReviews : []).map(toReview).filter((r): r is HumanReview => r !== null),
    error: err,
  };
}

export interface EvaluationStore {
  /** 프로그램 검증 레코드를 만든다. 같은 messageId가 있으면 기존 Judge·사람 평가를 보존하고 새 값으로 덮어쓰지 않는다(재생성 방지). */
  create(record: EvaluationRecord): Promise<EvaluationRecord>;
  get(messageId: string): Promise<EvaluationRecord | undefined>;
  list(): Promise<EvaluationRecord[]>;
  /** Judge 결과를 붙인다. 이미 ok인 결과는 보존하고 false를 돌려준다. */
  attachJudge(messageId: string, run: JudgeRun): Promise<boolean>;
  /** 사람 평가를 추가한다(Judge 결과는 수정하지 않는다). 레코드가 없으면 false. */
  addHumanReview(messageId: string, review: HumanReview): Promise<boolean>;
  delete(messageId: string): Promise<void>;
  /** 마지막 list에서 건너뛴 손상 레코드 수 */
  lastSkipped(): number;
}

export function createEvaluationStore(db: KeyValueDb): EvaluationStore {
  let skipped = 0;
  const get = async (messageId: string) => toEvaluationRecord(await db.get('evaluations', messageId)) ?? undefined;
  const put = (r: EvaluationRecord) => {
    const clean = toEvaluationRecord(r);
    if (!clean) throw new StorageError('unknown', '저장할 수 없는 평가 레코드 형식입니다.');
    return db.put('evaluations', r.messageId, clean);
  };
  return {
    async create(record) {
      const existing = await get(record.messageId);
      if (existing) return existing;
      await put(record);
      return (await get(record.messageId)) as EvaluationRecord;
    },
    get,
    async list() {
      skipped = 0;
      const out: EvaluationRecord[] = [];
      for (const raw of await db.list('evaluations')) {
        const r = toEvaluationRecord(raw);
        if (r) out.push(r);
        else skipped += 1;
      }
      return out.sort((a, b) => a.evaluatedAt.localeCompare(b.evaluatedAt));
    },
    async attachJudge(messageId, run) {
      const rec = await get(messageId);
      if (!rec) return false;
      const prev = rec.judge[run.target];
      if (prev && prev.status === 'ok') return false;
      await put({ ...rec, judge: { ...rec.judge, [run.target]: run } });
      return true;
    },
    async addHumanReview(messageId, review) {
      const rec = await get(messageId);
      if (!rec) return false;
      await put({ ...rec, humanReviews: [...rec.humanReviews, review] });
      return true;
    },
    delete: (messageId) => db.delete('evaluations', messageId),
    lastSkipped: () => skipped,
  };
}
