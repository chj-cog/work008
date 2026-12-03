import { useState } from 'react';
import { filterOptions, filterRecords, judgeOverall, programOverall, summarize, type DataOrigin, type EvalFilters, type EvalResultFilter, type EvaluationRecord, type JudgeRun, type JudgeTarget, type ReviewInput } from '../../evaluation';
import { JUDGE_CRITERIA, PROGRAM_CHECK_KEYS } from '../../evaluation';
import type { UserFeedback } from '../../types';
import { CRITERION_LABEL, ISSUE_LABEL, JUDGE_ERROR_LABEL, LIMITS, ms, PROGRAM_LABEL, pct, QUESTION_TYPE_LABEL, RESULT_FILTER_LABEL, VERDICT_LABEL } from './evalLabels';
import { ReviewPanel } from './ReviewPanel';

export interface EvalDashboardViewProps {
  records: EvaluationRecord[];
  feedback: UserFeedback[];
  productName: (productId: string) => string;
  /** 처음 보여 줄 데이터 구분. 기본 operational */
  defaultOrigin?: DataOrigin;
  /** 이 메시지를 Judge로 평가(실패 메시지 또는 null). 없으면 버튼을 숨기고 안내만 보인다 */
  onJudge?: (messageId: string) => Promise<string | null>;
  onReview?: (messageId: string, input: ReviewInput) => Promise<string | null>;
  /** Judge·사람 평가 저장 뒤 목록을 다시 불러온다 */
  onReload?: () => void;
  /** 손상되어 건너뛴 레코드 수 */
  skipped?: number;
  /** 개발 하니스 안내 문구 */
  notice?: string;
}

const verdictClass = (v: string | null) => `v v-${v ?? 'none'}`;

function Metric({ label, value, sub, help }: { label: string; value: string; sub?: string; help?: string }) {
  return (
    <div className="eval-metric" title={help}>
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        {sub ? <span className="muted small"> {sub}</span> : null}
      </dd>
    </div>
  );
}

function JudgeBlock({ title, run }: { title: string; run: JudgeRun | undefined }) {
  if (!run) return <p className="muted small">{title}: 평가하지 않음(미평가 — 성공·실패로 집계하지 않음)</p>;
  if (run.status === 'not_evaluated') {
    const why = run.reason === 'no_generated_text' ? '생성 원문을 저장하지 않아 평가할 수 없음' : run.reason === 'no_answer' ? '평가할 답변이 없음' : '이 답변에는 별도 평가 대상이 아님';
    return <p className="muted small">{title}: 미평가 — {why}</p>;
  }
  if (run.status === 'error') {
    return (
      <p className="banner banner-warn" role="status">
        {title}: Judge 오류 — {JUDGE_ERROR_LABEL[run.errorKind]}({run.errorCode}). 점수·판정을 만들지 않았으며 성공·실패로 집계하지 않습니다.
      </p>
    );
  }
  const v = run.verdict;
  return (
    <div className="eval-judge">
      <h5>{title}</h5>
      <ul className="eval-criteria">
        {JUDGE_CRITERIA.map((k) => (
          <li key={k} title={CRITERION_LABEL[k].help}>
            {CRITERION_LABEL[k].name}: <span className={verdictClass(v[k])}>{VERDICT_LABEL[v[k]]}</span>
          </li>
        ))}
      </ul>
      <p>
        점수 <strong>{v.score}</strong>/5 · {ISSUE_LABEL[v.issueKind]}
      </p>
      {v.missingConditions.length > 0 ? <p>누락된 필수 조건: {v.missingConditions.join(' / ')}</p> : null}
      {v.unsupportedClaims.length > 0 ? <p>근거 없는 주장: {v.unsupportedClaims.join(' / ')}</p> : null}
      <p className="muted">판단 이유(Judge): {v.comment}</p>
      {run.consistencyWarnings.length > 0 ? <p className="banner banner-warn">판정 사이의 모순 가능성: {run.consistencyWarnings.join(' ')}</p> : null}
      {run.biasNote === 'same_model' || run.biasNote === 'similar_model' ? <p className="banner banner-warn">생성기와 {run.biasNote === 'same_model' ? '같은' : '비슷한'} 모델이 평가했습니다. 자기 평가 편향 가능성이 있어 참고용으로만 보세요.</p> : null}
      <p className="muted small">
        모델 {run.judgeModel} · 프롬프트 {run.judgePromptVersion} · JSON {run.jsonMode === 'json_object' ? '객체 모드' : '프롬프트 지시(대체)'} · 시도 {run.attempts}회 · {ms(run.durationMs)} · {run.judgedAt}
      </p>
    </div>
  );
}

function Detail({ record, feedback, productName, onJudge, onReview, onChanged }: { record: EvaluationRecord; feedback: UserFeedback | undefined; productName: (id: string) => string; onJudge: EvalDashboardViewProps['onJudge']; onReview: EvalDashboardViewProps['onReview']; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const g = record.generation;
  const p = record.program;
  return (
    <aside className="eval-detail" aria-label="평가 상세">
      <h3>평가 상세</h3>
      <p className="muted small">
        메시지 {record.messageId} · {productName(record.productId)} · {ORIGIN_RECORD_LABEL[record.origin]} · {record.evaluatedAt}
      </p>
      <p className="muted small">
        프롬프트 {g.promptVersion ?? '미기록'} · 근거 정책 {g.evidencePolicy ?? '미기록'} · 인용 규격 {g.citationSpec ?? '미기록'} · 검색 {g.retrievalSettings ? `${g.retrievalSettings.mode}(임계값 ${g.retrievalSettings.similarityThreshold})` : '미기록'} · 생성 모델 {g.generationModel ?? '미기록'} · 제공 답변 {g.answerKind === 'restricted' ? '제한 답변' : g.answerKind === 'generated' ? '생성 답변' : '없음'}
      </p>

      <h4>A. 프로그램 검증</h4>
      {p ? (
        <>
          <ul className="eval-criteria">
            {PROGRAM_CHECK_KEYS.map((k) => (
              <li key={k} title={PROGRAM_LABEL[k].help}>
                {PROGRAM_LABEL[k].name}: <span className={verdictClass(p[k])}>{VERDICT_LABEL[p[k]]}</span>
              </li>
            ))}
          </ul>
          <p className="muted small">ID·규칙 수준 검증이며 의미적 정확성을 보장하지 않습니다. 전달 근거 {p.detail.usedEvidenceIds.length}개, 유효 인용 {p.detail.validCitationIds.length}개{p.detail.invalidCitationIds.length ? `, 무효 인용 ${p.detail.invalidCitationIds.length}개` : ''}.</p>
        </>
      ) : (
        <p className="muted small">프로그램 검증 없음(미평가)</p>
      )}

      <h4>B. LLM-as-a-Judge</h4>
      <JudgeBlock title="최종 제공 답변 평가" run={record.judge.final} />
      <JudgeBlock title="생성 답변 평가(프로그램 제한 전 원문)" run={record.judge.generated} />
      {onJudge ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setErr(null);
            void onJudge(record.messageId).then((e) => {
              setBusy(false);
              if (e) setErr(e);
              onChanged();
            });
          }}
        >
          {busy ? 'Judge 평가 중…' : record.judge.final?.status === 'ok' ? 'Judge 다시 평가(기존 결과는 보존됨)' : 'Judge로 평가'}
        </button>
      ) : (
        <p className="muted small">Judge 실행은 설정 화면에서 API 주소·모델이 설정되어 있어야 합니다.</p>
      )}
      {err ? <p className="banner banner-error" role="alert">{err}</p> : null}

      <h4>사용자 피드백</h4>
      <p className="muted small">{feedback ? `${feedback.rating === 'up' ? '👍 도움이 됨' : '👎 도움이 되지 않음'}${feedback.reason ? ` · 사유 ${feedback.reason}` : ''}${feedback.comment ? ` · ${feedback.comment}` : ''}` : '피드백 없음(미평가)'}</p>

      <ReviewPanel record={record} {...(onReview ? { onSubmit: async (input: ReviewInput) => { const e = await onReview(record.messageId, input); onChanged(); return e; } } : {})} />
    </aside>
  );
}

const ORIGIN_RECORD_LABEL: Record<DataOrigin, string> = { operational: '운영 데이터', fixture: '가상 데이터', dev_web: '개발용·미검증 웹자료' };
const ORIGIN_TAB_LABEL: Record<DataOrigin, string> = { operational: '운영 데이터', fixture: '가상 데이터(fixture)', dev_web: '개발용·미검증 웹자료' };
const ORIGIN_NOTICE: Record<DataOrigin, string> = {
  operational: '운영 데이터의 평가 결과입니다. 가상 데이터 결과는 포함되지 않습니다.',
  fixture: '가상 fixture 데이터의 평가 결과입니다. 실제 제품의 답변 품질을 뜻하지 않으며 운영 결과와 합산하지 않습니다.',
  dev_web: '[개발용·미검증] 비공식 웹자료를 포함한 개발용 데이터의 평가 결과입니다. 제조사 공식 자료 기반 품질이나 공개 가능 여부를 뜻하지 않으며 운영 결과와 합산하지 않습니다.',
};

export function EvalDashboardView(props: EvalDashboardViewProps) {
  const { records, feedback, productName } = props;
  const [origin, setOrigin] = useState<DataOrigin>(props.defaultOrigin ?? 'operational');
  const [filters, setFilters] = useState<EvalFilters>({ result: 'all' });
  const [target, setTarget] = useState<JudgeTarget>('final');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const inOrigin = records.filter((r) => r.origin === origin);
  const opts = filterOptions(inOrigin);
  const filtered = filterRecords(inOrigin, filters, feedback);
  const s = summarize(filtered, origin, feedback);
  const j = s.judge[target];
  const selected = filtered.find((r) => r.messageId === selectedId) ?? null;
  const fbById = new Map(feedback.map((f) => [f.messageId, f]));
  const set = (patch: Partial<EvalFilters>) => setFilters({ ...filters, ...patch });
  const originCount = (o: DataOrigin) => records.filter((r) => r.origin === o).length;

  return (
    <div className="page eval">
      <h2>평가</h2>
      {props.notice ? <p className="dev-banner" role="note">{props.notice}</p> : null}

      <div className="eval-origin" role="tablist" aria-label="데이터 구분">
        {(['operational', 'fixture', 'dev_web'] as const).filter((o) => o !== 'dev_web' || originCount(o) > 0 || props.defaultOrigin === 'dev_web').map((o) => (
          <button key={o} type="button" role="tab" aria-selected={origin === o} className={origin === o ? 'selected' : ''} onClick={() => { setOrigin(o); setSelectedId(null); }}>
            {ORIGIN_TAB_LABEL[o]} ({originCount(o)})
          </button>
        ))}
      </div>
      <p className={origin === 'operational' ? 'banner banner-info' : 'banner banner-warn'} role="note">{ORIGIN_NOTICE[origin]}</p>
      {props.skipped ? <p className="banner banner-warn" role="status">손상된 평가 기록 {props.skipped}건을 건너뛰었습니다.</p> : null}

      <form className="eval-filters" aria-label="필터" onSubmit={(e) => e.preventDefault()}>
        <label>제품
          <select value={filters.productId ?? ''} onChange={(e) => set({ productId: e.target.value || null })}>
            <option value="">전체</option>
            {opts.products.map((id) => <option key={id} value={id}>{productName(id)}</option>)}
          </select>
        </label>
        <label>질문 유형
          <select value={filters.questionType ?? ''} onChange={(e) => set({ questionType: (e.target.value || null) as EvalFilters['questionType'] })}>
            <option value="">전체</option>
            {opts.questionTypes.map((t) => <option key={t} value={t}>{QUESTION_TYPE_LABEL[t]}</option>)}
          </select>
        </label>
        <label>프롬프트 버전
          <select value={filters.promptVersion ?? ''} onChange={(e) => set({ promptVersion: e.target.value || null })}>
            <option value="">전체</option>
            {opts.promptVersions.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label>검색 설정
          <select value={filters.retrievalMode ?? ''} onChange={(e) => set({ retrievalMode: e.target.value || null })}>
            <option value="">전체</option>
            {opts.retrievalModes.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label>평가 결과
          <select value={filters.result ?? 'all'} onChange={(e) => set({ result: e.target.value as EvalResultFilter })}>
            {(Object.keys(RESULT_FILTER_LABEL) as EvalResultFilter[]).map((k) => <option key={k} value={k}>{RESULT_FILTER_LABEL[k]}</option>)}
          </select>
        </label>
        <label>Judge 대상
          <select value={target} onChange={(e) => setTarget(e.target.value as JudgeTarget)}>
            <option value="final">최종 제공 답변</option>
            <option value="generated">생성 답변(제한 전 원문)</option>
          </select>
        </label>
      </form>

      {records.length === 0 ? <p className="muted empty-chat">아직 평가 기록이 없습니다. 챗봇에서 답변이 완료되면 프로그램 검증 기록이 자동으로 생깁니다.</p> : null}

      <dl className="eval-metrics" aria-label="평가 요약">
        <Metric label="전체 평가 건수" value={`${s.total}건`} sub={filtered.length !== inOrigin.length ? `(필터 적용, 전체 ${inOrigin.length}건)` : undefined} />
        <Metric label="프로그램 검증" value={`통과 ${s.program.pass} · 실패 ${s.program.fail}`} sub={`해당 없음 ${s.program.na} · 미평가 ${s.program.notEvaluated}`} help="항목 중 하나라도 실패면 실패" />
        <Metric label="Judge 평가" value={`통과 ${j.overall.pass} · 실패 ${j.overall.fail}`} sub={`평가 ${j.evaluated} · 미평가 ${j.notEvaluated} · 오류 ${j.errors} · 평균 점수 ${j.avgScore === null ? '–' : j.avgScore.toFixed(1)}`} help="미평가·오류는 성공도 실패도 아님" />
        <Metric label="사용자 만족도" value={pct(s.user.satisfactionRate)} sub={`👍 ${s.user.up} · 👎 ${s.user.down} · 미응답 ${s.user.unrated}`} />
        <Metric label="근거성" value={pct(j.criteria.grounded.rate)} sub={`통과 ${j.criteria.grounded.pass} / 실패 ${j.criteria.grounded.fail}`} help={CRITERION_LABEL.grounded.help} />
        <Metric label="인용 정확성" value={pct(j.criteria.cited.rate)} sub={`통과 ${j.criteria.cited.pass} / 실패 ${j.criteria.cited.fail}`} help={CRITERION_LABEL.cited.help} />
        <Metric label="적절한 답변 제한" value={pct(j.criteria.refusal.rate)} sub={`통과 ${j.criteria.refusal.pass} / 실패 ${j.criteria.refusal.fail}`} help={CRITERION_LABEL.refusal.help} />
        <Metric label="모델 일치" value={pct(j.criteria.modelMatch.rate)} sub={`Judge 통과 ${j.criteria.modelMatch.pass} / 실패 ${j.criteria.modelMatch.fail} · 프로그램 실패 ${s.program.checks.productMatch.fail}`} help={CRITERION_LABEL.modelMatch.help} />
        <Metric label="안전 관련 실패" value={`${s.safetyFailures.judge + s.safetyFailures.human}건`} sub={`Judge ${s.safetyFailures.judge} · 사람 ${s.safetyFailures.human} · (프로그램이 제한한 답변 ${s.safetyFailures.programRestricted}건은 방어 동작이며 별도)`} />
        <Metric label="API 오류" value={`생성 ${s.apiErrors.generation}건 · Judge ${s.apiErrors.judge}건`} />
        <Metric label="평균 응답 시간" value={ms(s.avgResponseMs.value)} sub={`(시간이 기록된 ${s.avgResponseMs.samples}건 기준)`} />
        <Metric label="사람 평가" value={`${s.human.reviewed}건`} sub={`통과 ${s.human.pass} · 실패 ${s.human.fail} · 미평가 ${s.human.notReviewed}`} />
      </dl>

      <section aria-label="평가 불일치">
        <h3>평가 불일치(하나를 정답으로 확정하지 않음)</h3>
        <p className="muted small">
          프로그램↔Judge {s.disagreements.programVsJudge.length}건 · Judge↔사람 {s.disagreements.judgeVsHuman.length}건 · Judge↔사용자 {s.disagreements.judgeVsUser.length}건
          {j.biasSuspected > 0 ? ` · 생성기와 같거나 비슷한 모델이 평가한 Judge ${j.biasSuspected}건(편향 가능성)` : ''}
        </p>
      </section>

      <div className="eval-body">
        <table className="eval-table">
          <caption className="sr-only">평가 기록</caption>
          <thead>
            <tr><th>메시지</th><th>제품</th><th>프로그램</th><th>Judge</th><th>사람</th><th>사용자</th></tr>
          </thead>
          <tbody>
            {filtered.map((r) => {
              const pv = r.program ? programOverall(r.program) : null;
              const jv = judgeOverall(r.judge[target]);
              const run = r.judge[target];
              const hv = r.humanReviews.length;
              const u = fbById.get(r.messageId);
              return (
                <tr key={r.messageId} className={r.messageId === selected?.messageId ? 'selected' : ''}>
                  <td><button type="button" className="link-btn" onClick={() => setSelectedId(r.messageId)}>{r.messageId.slice(0, 10)}</button></td>
                  <td>{productName(r.productId)}</td>
                  <td><span className={verdictClass(pv)}>{pv === null ? '미평가' : VERDICT_LABEL[pv]}</span></td>
                  <td><span className={verdictClass(jv ?? (run?.status === 'error' ? 'error' : null))}>{jv !== null ? VERDICT_LABEL[jv] : run?.status === 'error' ? '오류' : '미평가'}</span></td>
                  <td>{hv > 0 ? `${hv}건` : '미평가'}</td>
                  <td>{u ? (u.rating === 'up' ? '👍' : '👎') : '–'}</td>
                </tr>
              );
            })}
            {filtered.length === 0 ? <tr><td colSpan={6} className="muted">조건에 맞는 평가 기록이 없습니다.</td></tr> : null}
          </tbody>
        </table>
        {selected ? <Detail record={selected} feedback={fbById.get(selected.messageId)} productName={productName} onJudge={props.onJudge} onReview={props.onReview} onChanged={() => props.onReload?.()} /> : null}
      </div>

      <section aria-label="평가의 의미와 한계">
        <h3>평가의 의미와 한계</h3>
        <ul>
          {LIMITS.map((l) => <li key={l} className="muted small">{l}</li>)}
        </ul>
      </section>
    </div>
  );
}
