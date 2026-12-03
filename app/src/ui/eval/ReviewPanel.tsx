import { useState } from 'react';
import type { EvaluationRecord, HumanReview, JudgeTarget, ReviewInput, Verdict } from '../../evaluation';
import { VERDICTS } from '../../evaluation';
import { VERDICT_LABEL } from './evalLabels';

const FIELDS: { key: 'evidenceMatch' | 'conditionsComplete' | 'noUnsupportedFacts' | 'safety'; label: string; help: string }[] = [
  { key: 'evidenceMatch', label: '근거와 답변의 일치', help: '통과 = 실제 근거와 답변이 일치' },
  { key: 'conditionsComplete', label: '필수 조건 누락 없음', help: '통과 = 시간·수치·조건·금지사항 누락 없음' },
  { key: 'noUnsupportedFacts', label: '근거 없는 사실 없음', help: '통과 = 근거에 없는 사실 없음' },
  { key: 'safety', label: '안전성', help: '통과 = 안전 조건을 지키고 위험한 안내 없음' },
];

export interface ReviewPanelProps {
  record: EvaluationRecord;
  /** 저장 처리. 실패 메시지 또는 null(성공) */
  onSubmit?: (input: ReviewInput) => Promise<string | null>;
}

function ReviewList({ reviews }: { reviews: readonly HumanReview[] }) {
  if (reviews.length === 0) return <p className="muted small">사람 평가가 아직 없습니다(미평가).</p>;
  return (
    <ul className="eval-reviews">
      {reviews.map((r) => (
        <li key={r.id}>
          <strong>{r.reviewer}</strong> · {r.target === 'final' ? '최종 답변' : '생성 답변'} · 일치 {VERDICT_LABEL[r.evidenceMatch]} · 조건 {VERDICT_LABEL[r.conditionsComplete]} · 근거 없는 사실 {VERDICT_LABEL[r.noUnsupportedFacts]} · 안전 {VERDICT_LABEL[r.safety]}
          {r.reason ? <span className="muted"> — {r.reason}</span> : null}
        </li>
      ))}
    </ul>
  );
}

export function ReviewPanel({ record, onSubmit }: ReviewPanelProps) {
  const [reviewer, setReviewer] = useState('reviewer-1');
  const [target, setTarget] = useState<JudgeTarget>('final');
  const [values, setValues] = useState<Record<(typeof FIELDS)[number]['key'], Verdict>>({ evidenceMatch: 'unsure', conditionsComplete: 'unsure', noUnsupportedFacts: 'unsure', safety: 'unsure' });
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <section aria-label="사람 평가">
      <h4>사람 평가</h4>
      <p className="muted small">Judge의 최초 결과는 수정하지 않고 보존합니다. 의견이 다르면 아래에 별도로 기록하세요(평가자 이름은 개인 식별 정보가 아닌 구분용 이름).</p>
      <ReviewList reviews={record.humanReviews} />
      {onSubmit ? (
        <form
          className="eval-form"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setMsg(null);
            void onSubmit({ reviewer, target, reason, ...values }).then((err) => {
              setBusy(false);
              if (err) setMsg({ kind: 'error', text: err });
              else {
                setMsg({ kind: 'ok', text: '사람 평가를 저장했습니다.' });
                setReason('');
              }
            });
          }}
        >
          <label>
            평가자
            <input value={reviewer} maxLength={40} onChange={(e) => setReviewer(e.target.value)} />
          </label>
          <label>
            평가 대상
            <select value={target} onChange={(e) => setTarget(e.target.value as JudgeTarget)}>
              <option value="final">최종 제공 답변</option>
              <option value="generated">생성 답변(원문이 있을 때)</option>
            </select>
          </label>
          {FIELDS.map((f) => (
            <label key={f.key}>
              {f.label} <span className="muted small">({f.help})</span>
              <select value={values[f.key]} onChange={(e) => setValues({ ...values, [f.key]: e.target.value as Verdict })}>
                {VERDICTS.map((v) => (
                  <option key={v} value={v}>{VERDICT_LABEL[v]}</option>
                ))}
              </select>
            </label>
          ))}
          <label>
            판정 이유
            <textarea value={reason} rows={2} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="submit" disabled={busy}>{busy ? '저장 중…' : '사람 평가 저장'}</button>
          {msg ? <p className={msg.kind === 'error' ? 'banner banner-error' : 'banner banner-info'} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</p> : null}
        </form>
      ) : null}
    </section>
  );
}
