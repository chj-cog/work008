/**
 * 비교 실험 정의·실행·비교 (docs/evaluation.md §13). 규칙:
 * - 한 실험에서는 하나의 주요 변수만 바꾼다. 기준(baseline)과 각 비교 조(arm)의 설정을 비교해 선언한 변수 외의 값이 다르면 실험을 거부한다.
 * - 같은 질문 세트·같은 평가 기준(Judge 모델·Judge 프롬프트)을 모든 조에 적용한다.
 * - 결과는 설정·표본 수·오류 수·프로그램 검증·Judge·사람·사용자 평가를 분리해 기록한다. 하나의 '승자'를 자동으로 정하지 않는다.
 * 실제 질문 실행(runCase)은 주입한다: 오프라인 테스트에서는 mock, 실제 실행은 scripts/eval-experiment.ts.
 */
import { summarize, type EvalSummary } from './aggregate';
import type { DataOrigin, EvaluationRecord, QuestionType } from './types';

export const EXPERIMENT_VARIABLES = ['retrieval_mode', 'similarity_threshold', 'prompt_version', 'evidence_policy'] as const;
export type ExperimentVariable = (typeof EXPERIMENT_VARIABLES)[number];

/** 실험 조건 전체(재현용 스냅샷). 비밀 정보 없음 */
export interface ExperimentConfig {
  /** vector | bm25 | hybrid */
  retrievalMode: string;
  similarityThreshold: number;
  promptVersion: string;
  evidencePolicy: string;
  generationModel: string;
  temperature: number;
  judgeModel: string;
  judgePromptVersion: string;
}

const VARIABLE_KEY: Record<ExperimentVariable, keyof ExperimentConfig> = {
  retrieval_mode: 'retrievalMode',
  similarity_threshold: 'similarityThreshold',
  prompt_version: 'promptVersion',
  evidence_policy: 'evidencePolicy',
};

export interface ExperimentArm {
  label: string;
  config: ExperimentConfig;
}

export interface ExperimentCase {
  id: string;
  productId: string;
  question: string;
  /** 질문 유형. 확정되지 않았으면 null(임의로 분류하지 않는다) */
  questionType: QuestionType | null;
}

export interface ExperimentSpec {
  id: string;
  title: string;
  /** 이번 실험에서 바꾸는 단 하나의 변수 */
  variable: ExperimentVariable;
  baseline: ExperimentArm;
  arms: ExperimentArm[];
  /** 질문 세트 식별(예: a8-live-v1) */
  questionSetId: string;
  origin: DataOrigin;
  /** 같은 질문을 몇 번 반복하는지(생성 비결정성 확인용) */
  repeat: number;
}

export function changedKeys(a: ExperimentConfig, b: ExperimentConfig): (keyof ExperimentConfig)[] {
  return (Object.keys(a) as (keyof ExperimentConfig)[]).filter((k) => a[k] !== b[k]);
}

/** 문제 목록(비어 있으면 유효). */
export function validateExperiment(spec: ExperimentSpec): string[] {
  const problems: string[] = [];
  const key = VARIABLE_KEY[spec.variable];
  if (!key) return [`알 수 없는 변수: ${String(spec.variable)}`];
  if (spec.arms.length < 1) problems.push('비교 조(arm)가 하나 이상 필요합니다.');
  if (!Number.isInteger(spec.repeat) || spec.repeat < 1 || spec.repeat > 20) problems.push('repeat는 1~20의 정수여야 합니다.');
  const labels = [spec.baseline.label, ...spec.arms.map((a) => a.label)];
  if (new Set(labels).size !== labels.length) problems.push('조(arm) 라벨은 서로 달라야 합니다.');
  for (const arm of spec.arms) {
    const changed = changedKeys(spec.baseline.config, arm.config);
    if (changed.length === 0) problems.push(`${arm.label}: 기준과 설정이 같습니다(변수 ${key}가 다르지 않음).`);
    else if (changed.length !== 1 || changed[0] !== key) problems.push(`${arm.label}: 선언한 변수(${key}) 외에 ${changed.join(', ')}가 다릅니다. 한 실험에서는 하나의 변수만 바꿀 수 있습니다.`);
  }
  return problems;
}

export interface CaseRun {
  case: ExperimentCase;
  repeatIndex: number;
  /** 실행·평가된 레코드(프로그램 검증, Judge, 사람 평가는 이후 추가될 수 있음). 실행 자체가 실패하면 null */
  record: EvaluationRecord | null;
  /** runCase가 던진 예외(품질 실패가 아니라 실행 오류로 분리 집계) */
  exception: string | null;
}

export interface ArmResult {
  label: string;
  config: ExperimentConfig;
  runs: CaseRun[];
  /** 요청한 실행 수 / 레코드를 얻은 수 / 실행 예외 수 */
  sampleSize: { requested: number; recorded: number; exceptions: number };
  summary: EvalSummary;
}

export interface ExperimentResult {
  spec: ExperimentSpec;
  startedAt: string;
  finishedAt: string;
  arms: ArmResult[];
  /** 항상 포함되는 한계 고지 */
  notes: string[];
}

export type RunCase = (config: ExperimentConfig, c: ExperimentCase, ctx: { armLabel: string; repeatIndex: number }) => Promise<EvaluationRecord>;

export const EXPERIMENT_NOTES = [
  '프로그램 검증은 ID·규칙 수준이며 의미적 정확성을 보장하지 않는다.',
  'Judge는 LLM의 의견이며 정답이 아니다. 생성기와 같거나 비슷한 모델이면 자기 평가 편향이 있을 수 있다(레코드의 biasNote 참조).',
  '프로그램·Judge·사람 평가가 어긋나도 임의로 하나를 확정하지 않는다.',
  '표본 수가 작으면 조 사이의 차이가 우연일 수 있다. 이 결과만으로 설정의 우열을 결정하지 않는다.',
  'fixture(가상) 데이터의 결과는 실제 제품 성능을 뜻하지 않는다.',
];

/** 모든 조에 같은 질문·같은 반복 횟수를 순서대로 실행한다. 설정 검증에 실패하면 실행하지 않고 throw한다. */
export async function runExperiment(spec: ExperimentSpec, cases: readonly ExperimentCase[], runCase: RunCase, opts: { now?: () => Date; signal?: AbortSignal } = {}): Promise<ExperimentResult> {
  const problems = validateExperiment(spec);
  if (problems.length > 0) throw new Error(`실험 설정 오류: ${problems.join(' / ')}`);
  const now = opts.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const arms: ArmResult[] = [];
  for (const arm of [spec.baseline, ...spec.arms]) {
    const runs: CaseRun[] = [];
    for (const c of cases) {
      for (let i = 0; i < spec.repeat; i += 1) {
        if (opts.signal?.aborted) break;
        try {
          runs.push({ case: c, repeatIndex: i, record: await runCase(arm.config, c, { armLabel: arm.label, repeatIndex: i }), exception: null });
        } catch (e) {
          runs.push({ case: c, repeatIndex: i, record: null, exception: e instanceof Error ? e.name : 'error' });
        }
      }
    }
    const records = runs.map((r) => r.record).filter((r): r is EvaluationRecord => r !== null);
    arms.push({
      label: arm.label,
      config: arm.config,
      runs,
      sampleSize: { requested: cases.length * spec.repeat, recorded: records.length, exceptions: runs.filter((r) => r.exception !== null).length },
      summary: summarize(records, spec.origin),
    });
  }
  return { spec, startedAt, finishedAt: now().toISOString(), arms, notes: EXPERIMENT_NOTES };
}

export interface ComparisonRow {
  label: string;
  isBaseline: boolean;
  /** 이 조에서 바꾼 값(기준은 기준값) */
  variableValue: string;
  requested: number;
  recorded: number;
  exceptions: number;
  /** 아래 비율은 pass/(pass+fail). 분모 0이면 null */
  programPassRate: number | null;
  judgePassRate: number | null;
  judgeAvgScore: number | null;
  judgeNotEvaluated: number;
  judgeErrors: number;
  humanReviewed: number;
  humanPassRate: number | null;
  userSatisfaction: number | null;
  generationApiErrors: number;
}

const ratio = (pass: number, fail: number): number | null => (pass + fail === 0 ? null : pass / (pass + fail));

/** 조별 결과를 나란히 놓는다. 우열·승자 판정은 하지 않는다. */
export function compareArms(result: ExperimentResult): ComparisonRow[] {
  const key = VARIABLE_KEY[result.spec.variable];
  return result.arms.map((a, i) => ({
    label: a.label,
    isBaseline: i === 0,
    variableValue: String(a.config[key]),
    requested: a.sampleSize.requested,
    recorded: a.sampleSize.recorded,
    exceptions: a.sampleSize.exceptions,
    programPassRate: ratio(a.summary.program.pass, a.summary.program.fail),
    judgePassRate: ratio(a.summary.judge.final.overall.pass, a.summary.judge.final.overall.fail),
    judgeAvgScore: a.summary.judge.final.avgScore,
    judgeNotEvaluated: a.summary.judge.final.notEvaluated,
    judgeErrors: a.summary.judge.final.errors,
    humanReviewed: a.summary.human.reviewed,
    humanPassRate: ratio(a.summary.human.pass, a.summary.human.fail),
    userSatisfaction: a.summary.user.satisfactionRate,
    generationApiErrors: a.summary.apiErrors.generation,
  }));
}
