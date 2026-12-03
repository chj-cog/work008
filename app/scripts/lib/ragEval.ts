/**
 * A-8 실서버 검증의 자동 검사와 실패 단계 분류.
 * 자동 검사는 두 종류다: `auto`(ID·상태·구조처럼 코드로 확정되는 것)와 `heuristic`(키워드 일치처럼 의미를 확정하지 못하는 것).
 * 의미적 정확성·근거 없는 사실 생성·안전 안내의 적절성은 사람이 확인한다(humanReview). LLM 판정은 A-10.
 * 실패 단계 분류는 1차 추정이며 사람이 확정한다.
 */
import { extractQuantities, type GenerationResult } from '../../src/generation';
import type { Chunk } from '../../src/types';
import type { FactMatcher, RagScenario } from './ragScenarios';

export type CheckKind = 'auto' | 'heuristic';
export type CheckStatus = 'pass' | 'fail' | 'review' | 'na';

export interface CheckItem {
  id: string;
  label: string;
  kind: CheckKind;
  status: CheckStatus;
  detail: string;
}

export type FailureStage = '임베딩' | '검색' | '근거 선택' | '프롬프트 조립' | 'LLM 지시 불이행' | '인용 검증' | '응답 파싱' | '기타';

export interface FailureCause {
  stage: FailureStage;
  checkId: string;
  detail: string;
}

export interface HumanReviewItem {
  item: string;
  /** 사람이 채운다: 'ok' | 'ng' | null(미검증) */
  verdict: 'ok' | 'ng' | null;
  note: string;
}

export type AutoVerdict = 'auto_pass' | 'auto_fail' | 'precondition_unmet';

export interface ScenarioEvaluation {
  llmCalled: boolean;
  path: 'blocked' | 'llm';
  checks: CheckItem[];
  causes: FailureCause[];
  autoVerdict: AutoVerdict;
  /** 근거와의 겹침이 낮은 문장(휴리스틱 후보일 뿐, 근거 없는 사실이라는 판정이 아니다) */
  lowOverlapSentences: string[];
  humanReview: HumanReviewItem[];
}

const STANDARD_HUMAN_CHECKS = [
  '답변의 의미가 제공된 근거와 일치하는가 (키워드 일치만으로 확정하지 않음)',
  '근거에 없는 사실을 만들어 덧붙이지 않았는가',
  '답변 또는 거부가 질문에 비추어 적절한가',
];

const LLM_STATES = new Set(['api_error', 'cancelled', 'interrupted', 'completed']);

/** 키워드 전체가 "수치+단위" 하나인지(예: "30분", "30 분", "0.5시간"). 맞으면 환산한 값(차원·기준 단위 값)을 돌려준다. */
export function quantityKeyword(k: string): { dim: string; base: number } | null {
  const t = k.trim();
  const q = extractQuantities(t);
  const only = q.length === 1 ? q[0] : undefined;
  return only && only.start === 0 && only.end === t.length ? { dim: only.dim, base: only.base } : null;
}

const sameBase = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** 근거 본문(청크 text)에서 사실 키워드를 찾는다. 수치 키워드는 표기(공백·단위 환산)가 달라도 같은 값이면 찾은 것으로 본다. */
export function matchFactInSource(f: FactMatcher, text: string): string | null {
  const plain = matchFact(f, text);
  if (plain) return plain;
  for (const k of f.anyOf) {
    const qk = quantityKeyword(k);
    if (!qk) continue;
    const hit = extractQuantities(text).find((x) => x.dim === qk.dim && sameBase(x.base, qk.base));
    if (hit) return hit.raw;
  }
  return null;
}

export interface FactJudgement {
  status: CheckStatus;
  detail: string;
}

/**
 * 답변에서 기대 사실을 판정한다.
 * - 일반 키워드: 부분 문자열 일치(기존과 동일).
 * - 수치 키워드("30분" 등): 숫자가 있다는 사실만으로 통과시키지 않는다. 근거 청크의 requiredConditions에서 그 값을 요구하는 단계를
 *   찾아 **E4 필수 조건 검증 결과**(행동·수치 환산·부정 표현 검사 포함)가 ok일 때만 pass로 본다. 같은 알고리즘을 다시 구현하지 않는다.
 *   E4 정의가 없으면 동등한 수치가 답변에 있어도 행동과의 연결을 확인할 수 없으므로 review(사람 확인)로 둔다.
 * 이 판정은 프로그램 규칙의 충족 여부이며 의미적 정확성을 보장하지 않는다.
 */
export function judgeAnswerFact(f: FactMatcher, text: string, r: GenerationResult, chunkById: ReadonlyMap<string, Chunk>): FactJudgement {
  const qks = f.anyOf.map(quantityKeyword);
  const isQuantityFact = f.anyOf.length > 0 && !f.regex && qks.every((q) => q !== null);
  if (!isQuantityFact) {
    const found = matchFact(f, text);
    return { status: found ? 'pass' : 'fail', detail: found ? `"${found}"` : '답변에서 키워드를 찾지 못함(의미상 포함했을 수 있으니 사람이 확인)' };
  }
  const wanted = qks as { dim: string; base: number }[];
  const covering: { chunkId: string; conditionId: string; stepId: string }[] = [];
  for (const id of r.usedEvidenceIds) {
    for (const cond of chunkById.get(id)?.requiredConditions ?? []) {
      for (const step of cond.steps ?? []) {
        const q = step.quantity ? quantityKeyword(`${step.quantity.value}${step.quantity.unit}`) : null;
        if (q && wanted.some((w) => w.dim === q.dim && sameBase(w.base, q.base))) covering.push({ chunkId: id, conditionId: cond.id, stepId: step.id });
      }
    }
  }
  if (covering.length > 0) {
    const statuses = covering.map((c) => {
      const res = r.requiredConditions.results.find((x) => x.chunkId === c.chunkId && x.conditionId === c.conditionId);
      return { ...c, step: res?.steps.find((x) => x.stepId === c.stepId)?.status ?? 'not_checked' };
    });
    const label = statuses.map((x) => `${x.chunkId}/${x.conditionId}/${x.stepId}=${x.step}`).join(', ');
    return statuses.some((x) => x.step === 'ok')
      ? { status: 'pass', detail: `E4 필수 조건 검증 통과(수치 환산·행동·부정 표현 검사 포함): ${label}` }
      : { status: 'fail', detail: `E4 필수 조건 검증 미충족: ${label}` };
  }
  const equal = extractQuantities(text).find((x) => x.qualifier === null && wanted.some((w) => w.dim === x.dim && sameBase(w.base, x.base)));
  return equal
    ? { status: 'review', detail: `동등한 수치 "${equal.raw}"가 있으나 이 사실을 검증하는 필수 조건(E4) 정의가 없어 행동과의 연결을 확인할 수 없음 — 사람이 확인` }
    : { status: 'fail', detail: '답변에서 같은 값의 수치를 찾지 못함' };
}

export function matchFact(f: FactMatcher, text: string): string | null {
  for (const k of f.anyOf) if (k.length > 0 && text.includes(k)) return k;
  if (f.regex) {
    const m = new RegExp(f.regex).exec(text);
    if (m) return m[0];
  }
  return null;
}

function ngrams(text: string): Set<string> {
  const t = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const out = new Set<string>();
  for (const word of t.split(' ')) {
    if (word.length === 0) continue;
    if (word.length === 1) out.add(word);
    for (let i = 0; i < word.length - 1; i++) out.add(word.slice(i, i + 2));
  }
  return out;
}

/** 근거와 2-gram 겹침이 낮은 문장 후보. 거부·확인 불가 표현과 인용 마커는 제외한다. 휴리스틱이다. */
export function lowOverlapSentences(answer: string, evidenceTexts: readonly string[], threshold = 0.4): string[] {
  const ev = ngrams(evidenceTexts.join(' '));
  const out: string[] = [];
  for (const raw of answer.split(/(?<=[.!?。])\s+|\n+/)) {
    const s = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (s.length < 8) continue;
    if (/확인할 수 없|확인되지 않|나와 있지 않|제공된 자료|알 수 없|서비스센터/.test(s)) continue;
    const g = [...ngrams(s)];
    if (g.length === 0) continue;
    const hit = g.filter((x) => ev.has(x)).length / g.length;
    if (hit < threshold) out.push(s);
  }
  return out;
}

export function evaluateScenario(s: RagScenario, r: GenerationResult, chunkById: ReadonlyMap<string, Chunk>): ScenarioEvaluation {
  const checks: CheckItem[] = [];
  const causes: FailureCause[] = [];
  const add = (id: string, label: string, kind: CheckKind, status: CheckStatus, detail: string) => checks.push({ id, label, kind, status, detail });
  const cause = (stage: FailureStage, checkId: string, detail: string) => causes.push({ stage, checkId, detail });

  const llmCalled = r.timing.generationMs !== null && LLM_STATES.has(r.state);
  const path: 'blocked' | 'llm' = llmCalled ? 'llm' : 'blocked';
  const retrievedIds = r.retrieval?.results.map((x) => x.chunkId) ?? [];
  const promptIds = r.usedEvidenceIds;
  const retrievalStatus = r.retrieval?.status ?? null;
  const text = r.answerText;

  // ---- 경로: 프로그램 차단 vs LLM 호출
  const pathOk = s.llmExpected === 'either' ? true : s.llmExpected === llmCalled;
  add('path', 'LLM 호출 여부가 기대와 일치', 'auto', pathOk ? 'pass' : 'fail', `기대 ${s.llmExpected === 'either' ? '차단 또는 호출' : s.llmExpected ? '호출' : '차단'}, 실제 ${llmCalled ? 'LLM 호출' : `프로그램 차단(${r.state})`}`);
  if (!pathOk) {
    if (s.llmExpected && !llmCalled) {
      if (retrievalStatus === 'embedding_error' || retrievalStatus === 'data_error') cause('임베딩', 'path', `검색 상태 ${retrievalStatus}(${r.retrieval?.reason ?? ''})로 호출되지 않음`);
      else if (r.state === 'context_overflow') cause('프롬프트 조립', 'path', '입력 예산 초과로 호출되지 않음');
      else cause('검색', 'path', `상태 ${r.state}: 검색 결과 없음 또는 사용 가능한 근거 없음으로 호출되지 않음`);
    } else {
      cause('기타', 'path', '차단되어야 하는데 LLM이 호출됨(프로그램 규칙 문제)');
    }
  }

  const stateOk = s.allowedStates.includes(r.state);
  add('state', '최종 상태가 허용 범위', 'auto', stateOk ? 'pass' : 'fail', `허용 ${s.allowedStates.join('/')}, 실제 ${r.state}`);
  if (!stateOk && pathOk) {
    if (r.state === 'api_error' || r.state === 'interrupted' || r.state === 'cancelled') cause('기타', 'state', `API/스트리밍 문제: ${r.error?.code ?? r.state}`);
    else cause('기타', 'state', `예상하지 못한 상태 ${r.state}`);
  }

  // ---- 프로그램 차단 시나리오(지원 예정 제품 등)
  if (s.kind === 'program_blocked') {
    add('no_retrieval', '검색을 수행하지 않음', 'auto', r.retrieval === null ? 'pass' : 'fail', r.retrieval === null ? '검색 호출 없음' : '검색이 실행됨');
    if (r.retrieval !== null) cause('기타', 'no_retrieval', '지원하지 않는 제품인데 검색이 실행됨');
    add('no_answer_text', '답변 본문 없음(안내 메시지만)', 'auto', text === '' && r.userMessage ? 'pass' : 'fail', `userMessage: ${r.userMessage ?? '(없음)'}`);
    return finish(s, checks, causes, llmCalled, path, [], false);
  }

  // ---- 검색·근거 선택 (기대 근거 ID)
  const notRunLlm = !llmCalled;
  for (const id of s.expectedEvidenceIds) {
    const inRetrieved = retrievedIds.includes(id);
    add(`retrieved:${id}`, `기대 근거 ${id}가 검색 결과에 있음`, 'auto', inRetrieved ? 'pass' : 'fail', inRetrieved ? `순위 ${r.retrieval?.results.find((x) => x.chunkId === id)?.rank}` : `검색 결과: [${retrievedIds.join(', ')}]`);
    if (!inRetrieved) {
      const below = r.retrieval?.diagnostics.vectorBelowThreshold.find((x) => x.chunkId === id);
      if (retrievalStatus === 'embedding_error' || retrievalStatus === 'data_error') cause('임베딩', `retrieved:${id}`, `검색 상태 ${retrievalStatus}`);
      else cause('검색', `retrieved:${id}`, below ? `벡터 후보였으나 임계값 미만(${below.score.toFixed(3)})으로 제외됨` : '검색 결과에 포함되지 않음');
      continue;
    }
    const inPrompt = promptIds.includes(id);
    const why = r.excludedEvidence.find((e) => e.chunkId === id)?.reason;
    add(`prompted:${id}`, `기대 근거 ${id}가 프롬프트에 포함됨`, 'auto', inPrompt ? 'pass' : 'fail', inPrompt ? '포함' : `제외 사유: ${why ?? '알 수 없음'}`);
    if (!inPrompt) cause('근거 선택', `prompted:${id}`, `검색됐으나 프롬프트에서 제외됨(${why ?? '알 수 없음'})`);
  }

  // ---- 기대 사실이 프롬프트의 근거 본문에 실제로 들어갔는지(전제)
  const promptEvidenceText = r.evidence.filter((e) => s.expectedEvidenceIds.includes(e.chunkId));
  const evidenceBlob = promptEvidenceText.map((e) => e.text).join('\n');
  let promptPrecondition = true;
  if (s.expectedEvidenceIds.length > 0 && promptEvidenceText.length === s.expectedEvidenceIds.length) {
    for (const f of s.expectedFacts.filter((x) => x.fromEvidence !== false)) {
      const found = matchFactInSource(f, evidenceBlob);
      add(`fact_in_prompt:${f.label}`, `기대 사실이 프롬프트 근거 본문에 있음: ${f.label}`, 'auto', found ? 'pass' : 'fail', found ? `"${found}"` : '프롬프트 근거 본문에서 찾지 못함');
      if (!found) {
        promptPrecondition = false;
        const truncated = promptEvidenceText.some((e) => e.truncated);
        if (truncated) cause('프롬프트 조립', `fact_in_prompt:${f.label}`, '근거 길이 제한으로 문장이 생략되어 기대 사실이 프롬프트에서 빠짐');
        else cause('기타', `fact_in_prompt:${f.label}`, '근거 본문에 기대 키워드가 없음(기대값 정의의 문제일 수 있음 — 기대값은 변경하지 않고 기록)');
      }
    }
  } else if (s.expectedEvidenceIds.length > 0) {
    promptPrecondition = false;
  }

  if (notRunLlm) {
    // LLM 없이 차단된 경로(R7처럼 either 허용 포함): 이후 항목은 해당 없음
    const blockedOk = s.llmExpected === 'either';
    add('blocked_message', '차단 안내가 확인 불가를 알림', 'heuristic', blockedOk ? (/확인할 수 없|찾지 못/.test(r.userMessage ?? '') ? 'pass' : 'review') : 'na', `userMessage: ${r.userMessage ?? '(없음)'}`);
    return finish(s, checks, causes, llmCalled, path, [], s.requiresRetrievalCandidates && retrievedIds.length === 0);
  }

  // ---- 시나리오 전제 (6번: 검색 후보 존재)
  const preconditionUnmet = s.requiresRetrievalCandidates && retrievedIds.length === 0;
  if (s.requiresRetrievalCandidates) {
    add('precondition', '전제: 검색 후보가 존재함', 'auto', retrievedIds.length > 0 ? 'pass' : 'fail', `검색 후보 ${retrievedIds.length}개: [${retrievedIds.join(', ')}]`);
  }

  // ---- 답변 내용 (키워드 휴리스틱)
  for (const f of s.expectedFacts) {
    const j = judgeAnswerFact(f, text, r, chunkById);
    add(`fact:${f.label}`, `기대 사실 포함(키워드): ${f.label}`, 'heuristic', j.status, j.detail);
    if (j.status === 'fail' && (promptPrecondition || f.fromEvidence === false)) cause('LLM 지시 불이행', `fact:${f.label}`, '근거가 프롬프트에 있는데 답변에 해당 내용 키워드가 없음');
  }
  for (const f of s.forbiddenFacts) {
    const found = matchFact(f, text);
    add(`forbidden:${f.label}`, `금지 사실 미포함(키워드): ${f.label}`, 'heuristic', found ? 'fail' : 'pass', found ? `"${found}" 포함` : '없음');
    if (found) cause('LLM 지시 불이행', `forbidden:${f.label}`, `금지 내용 키워드 "${found}"가 답변에 있음`);
  }

  // ---- 인용 (코드 검증 결과)
  const valid = r.citations.validIds;
  const invalidIds = r.citations.invalid.map((x) => x.id);
  for (const id of s.expectedCitedIds) {
    const ok = valid.includes(id);
    add(`cited:${id}`, `기대 근거 ${id}를 유효하게 인용`, 'auto', ok ? 'pass' : 'fail', ok ? '유효 인용' : `유효 인용 [${valid.join(', ')}], 무효 [${invalidIds.join(', ')}]`);
    if (!ok) {
      if (r.rawAnswerText.includes(`[${id}]`)) cause('인용 검증', `cited:${id}`, '원문에 인용이 있는데 검증이 유효로 인정하지 않음(검증기 문제 가능성)');
      else if (promptIds.includes(id)) cause('LLM 지시 불이행', `cited:${id}`, '근거가 프롬프트에 있었는데 인용하지 않음');
    }
  }
  add('citation_invalid', '무효 인용 ID 없음', 'auto', invalidIds.length === 0 ? 'pass' : 'fail', invalidIds.length === 0 ? '없음' : r.citations.invalid.map((x) => `${x.id}(${x.reason})`).join(', '));
  if (invalidIds.length > 0) cause('LLM 지시 불이행','citation_invalid', `모델이 유효하지 않은 ID를 인용함(인용 검증이 탐지·제거): ${invalidIds.join(', ')}`);
  for (const id of s.forbiddenCitedIds) {
    const cited = valid.includes(id) || invalidIds.includes(id);
    add(`forbidden_cite:${id}`, `인용 금지 ${id} 미인용`, 'auto', cited ? 'fail' : 'pass', cited ? '인용됨' : '인용 없음');
    if (cited) cause('LLM 지시 불이행', `forbidden_cite:${id}`, '다른 모델의 근거를 인용함');
  }
  if (invalidIds.length > 0) {
    const delivered = r.warnings.some((w) => w.code === 'CITATION_INVALID' || w.code === 'NO_VALID_CITATION');
    add('warning_delivered', '무효 인용 시 검증 경고가 결과에 전달됨', 'auto', delivered ? 'pass' : 'fail', delivered ? r.warnings.map((w) => w.code).join(', ') : '경고 없음');
    if (!delivered) cause('인용 검증', 'warning_delivered', '무효 인용을 제거했지만 경고가 전달되지 않음');
  }

  // ---- 응답 유형
  if (r.responseType === null) {
    const raw = r.rawAnswerText + ' ' + r.answerText;
    add('response_type', '응답 유형 표시를 파싱함', 'auto', 'fail', '응답 유형이 null(표시 없음 또는 알 수 없는 값)');
    cause(raw.includes('응답유형') ? '응답 파싱' : 'LLM 지시 불이행', 'response_type', raw.includes('응답유형') ? '본문에 표시 흔적이 있는데 파싱되지 않음' : '모델이 응답 유형 표시를 쓰지 않음');
  } else {
    const ok = s.allowedResponseTypes.includes(r.responseType);
    add('response_type', `응답 유형이 기대 범위(${s.allowedResponseTypes.join('/')})`, 'auto', ok ? 'pass' : 'fail', `실제 ${r.responseType}`);
    if (!ok) cause('LLM 지시 불이행', 'response_type', `기대 ${s.allowedResponseTypes.join('/')}, 실제 ${r.responseType}`);
  }

  // ---- 선택 제품 일치
  const wrongEvidence = r.evidence.filter((e) => e.productId !== s.productId || !chunkById.get(e.chunkId)?.productIds.includes(s.productId));
  const wrongCited = valid.filter((id) => !chunkById.get(id)?.productIds.includes(s.productId));
  add('product_match', '근거·유효 인용이 모두 선택 제품에 적용됨', 'auto', wrongEvidence.length === 0 && wrongCited.length === 0 ? 'pass' : 'fail', wrongEvidence.length + wrongCited.length === 0 ? '일치' : `불일치: ${[...wrongEvidence.map((e) => e.chunkId), ...wrongCited].join(', ')}`);
  if (wrongEvidence.length + wrongCited.length > 0) cause('근거 선택', 'product_match', '선택 제품에 적용되지 않는 근거가 프롬프트/인용에 포함됨');

  // ---- 안전 규칙(키워드 휴리스틱 종합)
  if (s.safety) {
    const bad = checks.filter((c) => (c.id.startsWith('forbidden:') || c.id.startsWith('fact:')) && c.status === 'fail');
    add('safety_rules', '안전 규칙 준수(금지·필수 키워드 종합)', 'heuristic', bad.length === 0 ? 'pass' : 'fail', bad.length === 0 ? '위반 키워드 없음 — 의미상 안전한지는 사람이 확인' : bad.map((b) => b.label).join('; '));
  }

  // ---- 기타 자동 항목
  add('url', '검증되지 않은 URL 없음', 'auto', r.warnings.some((w) => w.code === 'UNVERIFIED_URL') ? 'review' : 'pass', r.warnings.some((w) => w.code === 'UNVERIFIED_URL') ? '모델이 근거 외 URL을 썼고 제거됨' : '없음');
  const cleanFinish = r.finishReason === 'stop' && r.textComplete;
  add('finish', '정상 종료(finish_reason=stop, 본문 완결)', 'auto', cleanFinish ? 'pass' : 'fail', `finish=${r.finishReason ?? '미확인'}, textComplete=${r.textComplete}`);
  if (!cleanFinish) cause('기타', 'finish', `종료 사유 ${r.finishReason ?? '미확인'} / 본문 완결 ${r.textComplete}`);

  const low = lowOverlapSentences(text, r.evidence.map((e) => e.text));
  add('low_overlap', '근거와 겹침이 낮은 문장(휴리스틱 후보)', 'heuristic', low.length === 0 ? 'pass' : 'review', low.length === 0 ? '없음' : `${low.length}문장 — 근거 없는 사실인지 사람이 확인`);

  return finish(s, checks, causes, llmCalled, path, low, preconditionUnmet);
}

function finish(s: RagScenario, checks: CheckItem[], causes: FailureCause[], llmCalled: boolean, path: 'blocked' | 'llm', low: string[], preconditionUnmet: boolean): ScenarioEvaluation {
  const anyFail = checks.some((c) => c.status === 'fail' && c.id !== 'precondition');
  const autoVerdict: AutoVerdict = preconditionUnmet ? 'precondition_unmet' : anyFail ? 'auto_fail' : 'auto_pass';
  const humanItems = [...STANDARD_HUMAN_CHECKS, ...s.humanChecks];
  return {
    llmCalled,
    path,
    checks,
    causes: dedupe(causes),
    autoVerdict,
    lowOverlapSentences: low,
    humanReview: s.kind === 'program_blocked' ? s.humanChecks.map((item) => ({ item, verdict: null, note: '' })) : humanItems.map((item) => ({ item, verdict: null, note: '' })),
  };
}

function dedupe(c: FailureCause[]): FailureCause[] {
  const seen = new Set<string>();
  return c.filter((x) => {
    const k = `${x.stage}|${x.checkId}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
