import { useState } from 'react';
import { splitCitations, copyText } from '../../chat/safeDisplay';
import { answerBanner, type Banner } from '../../chat/stateMessages';
import type { ChatMessage, FeedbackReason, StoredSource, UserFeedback } from '../../types';
import { FEEDBACK_REASONS } from '../../types';

export const REASON_LABEL: Record<FeedbackReason, string> = {
  inaccurate: '내용이 부정확함',
  missing_info: '필요한 정보가 없음',
  irrelevant: '질문과 관련 없음',
  source_wrong: '출처가 맞지 않음',
  other: '기타',
};

/** 공식 링크는 http(s)만 허용한다. */
export function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

export function BannerView({ banner, onAction }: { banner: Banner; onAction?: (a: NonNullable<Banner['action']>) => void }) {
  return (
    <div className={`banner banner-${banner.tone}`} role={banner.tone === 'error' ? 'alert' : 'status'} data-banner={banner.id}>
      <strong>{banner.title}</strong>
      <span>{banner.detail}</span>
      {banner.action && onAction ? (
        <button type="button" onClick={() => onAction(banner.action as NonNullable<Banner['action']>)}>
          {banner.action === 'open_settings' ? '설정 열기' : banner.action === 'retry_download' ? '다시 시도' : '새 질문하기'}
        </button>
      ) : null}
    </div>
  );
}

function FeedbackBar(props: { message: ChatMessage; feedback: UserFeedback | undefined; onSave: (rating: 'up' | 'down', extra: { reason?: FeedbackReason; comment?: string }) => void }) {
  const { feedback, onSave } = props;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<FeedbackReason | ''>(feedback?.reason ?? '');
  const [comment, setComment] = useState(feedback?.comment ?? '');
  const rating = feedback?.rating;
  return (
    <div className="feedback" aria-label="답변 평가">
      <button type="button" aria-pressed={rating === 'up'} aria-label="도움이 됐어요" onClick={() => onSave('up', { ...(reason ? { reason } : {}), comment })}>👍</button>
      <button type="button" aria-pressed={rating === 'down'} aria-label="도움이 안 됐어요" onClick={() => { onSave('down', { ...(reason ? { reason } : {}), comment }); setOpen(true); }}>👎</button>
      {rating ? (
        <button type="button" className="link-btn" onClick={() => setOpen((o) => !o)}>{open ? '사유 닫기' : '사유·의견 수정'}</button>
      ) : null}
      {open && rating ? (
        <form className="feedback-form" onSubmit={(e) => { e.preventDefault(); onSave(rating, { ...(reason ? { reason } : {}), comment }); setOpen(false); }}>
          <label>
            사유(선택)
            <select value={reason} onChange={(e) => setReason(e.target.value as FeedbackReason | '')}>
              <option value="">선택 안 함</option>
              {FEEDBACK_REASONS.map((r) => <option key={r} value={r}>{REASON_LABEL[r]}</option>)}
            </select>
          </label>
          <label>
            의견(선택)
            <textarea value={comment} maxLength={1000} rows={2} onChange={(e) => setComment(e.target.value)} />
          </label>
          <button type="submit">저장</button>
        </form>
      ) : null}
      {rating ? <span className="muted" role="status">평가를 저장했습니다.</span> : null}
    </div>
  );
}

/** 링크 문구: 변환기가 제목에 붙인 '[개발용·미검증] 비공식' 표기가 있으면 공식 자료로 오해하지 않게 한다. */
export function sourceLinkLabel(docTitle: string, prefix = ''): string {
  return /비공식/.test(docTitle) ? '출처 페이지 열기 (비공식·미검증)' : `${prefix}공식 자료 열기`;
}

function SourceCard({ source, index, onOpen }: { source: StoredSource; index: number; onOpen: () => void }) {
  const href = safeHref(source.sourceUrl);
  return (
    <li className="source-card" data-chunk-id={source.chunkId}>
      <button type="button" className="link-btn" onClick={onOpen}>
        <span className="cite-num">{index}</span>
        <strong>{source.docTitle}</strong>
      </button>
      <span className="muted">{source.productName ? `${source.productName} · ` : ''}{source.section}</span>
      {source.sentence ? <q className="source-sentence">{source.sentence}</q> : null}
      {href ? <a href={href} target="_blank" rel="noopener noreferrer">{sourceLinkLabel(source.docTitle)}</a> : null}
    </li>
  );
}

export interface MessageViewProps {
  message: ChatMessage;
  feedback: UserFeedback | undefined;
  onOpenSource: (message: ChatMessage, chunkId: string) => void;
  onFeedback: (messageId: string, rating: 'up' | 'down', extra: { reason?: FeedbackReason; comment?: string }) => void;
  onBannerAction: (a: NonNullable<Banner['action']>) => void;
}

export function MessageView({ message, feedback, onOpenSource, onFeedback, onBannerAction }: MessageViewProps) {
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  if (message.role === 'user') {
    return (
      <div className="msg msg-user">
        <p>{message.content}</p>
      </div>
    );
  }
  const sources = message.sources ?? [];
  const segments = splitCitations(message.content, sources.map((s) => s.chunkId));
  const banner = answerBanner(message);
  const complete = message.status === 'complete';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText(message));
      setCopied('ok');
    } catch {
      setCopied('fail');
    }
  };
  return (
    <div className={`msg msg-assistant${message.answerKind === 'restricted' ? ' msg-restricted' : ''}`} data-message-id={message.id} data-answer-kind={message.answerKind}>
      {banner ? <BannerView banner={banner} onAction={onBannerAction} /> : null}
      <p className="msg-text">
        {segments.map((s, i) =>
          s.type === 'text' ? (
            <span key={i}>{s.text}</span>
          ) : (
            <button key={i} type="button" className="cite" aria-label={`출처 ${s.index} 보기`} onClick={() => onOpenSource(message, s.chunkId)}>[{s.index}]</button>
          ),
        )}
      </p>
      {message.answerKind !== 'restricted' && message.warnings && message.warnings.length > 0 ? (
        <ul className="warnings" aria-label="주의 사항">
          {message.warnings.filter((w) => w.code !== 'WEAK_EVIDENCE' || !banner).map((w) => <li key={w.code}>{w.message}</li>)}
        </ul>
      ) : null}
      {sources.length > 0 ? (
        <>
          <h4 className="sources-title">출처 {message.answerKind === 'restricted' ? '(매뉴얼 원문 문장)' : ''}</h4>
          <ul className="source-list">
            {sources.map((s, i) => <SourceCard key={s.chunkId + i} source={s} index={i + 1} onOpen={() => onOpenSource(message, s.chunkId)} />)}
          </ul>
          {message.answerKind !== 'restricted' ? <p className="muted small">출처 번호는 근거 자료가 실제로 있음을 뜻하며, 답변 내용이 그 근거와 일치하는지는 직접 확인해야 합니다.</p> : null}
        </>
      ) : null}
      <div className="msg-actions">
        <button type="button" onClick={() => void copy()}>답변 복사</button>
        {copied ? <span className="muted" role="status">{copied === 'ok' ? '복사했습니다.' : '복사하지 못했습니다.'}</span> : null}
      </div>
      {complete ? <FeedbackBar message={message} feedback={feedback} onSave={(r, extra) => onFeedback(message.id, r, extra)} /> : null}
    </div>
  );
}
