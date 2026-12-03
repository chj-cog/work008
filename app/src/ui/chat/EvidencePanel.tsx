import type { StoredSource } from '../../types';
import { safeHref, sourceLinkLabel } from './MessageView';

export interface EvidencePanelProps {
  source: StoredSource;
  /** 데이터셋의 근거 청크 원문(공식 자료 발췌). 없으면 표시하지 않는다. */
  chunkText: string | null;
  onClose: () => void;
}

/** 근거 상세: 데스크톱은 오른쪽 패널, 모바일은 전체 화면 모달(CSS). */
export function EvidencePanel({ source, chunkText, onClose }: EvidencePanelProps) {
  const href = safeHref(source.sourceUrl);
  return (
    <aside className="evidence" role="dialog" aria-modal="false" aria-labelledby="evidence-title">
      <div className="evidence-head">
        <h2 id="evidence-title">근거 상세</h2>
        <button type="button" onClick={onClose} aria-label="근거 상세 닫기">닫기</button>
      </div>
      <dl>
        <dt>문서</dt>
        <dd>{source.docTitle}</dd>
        {source.productName ? (
          <>
            <dt>제품</dt>
            <dd>{source.productName}</dd>
          </>
        ) : null}
        <dt>섹션</dt>
        <dd>{source.section}</dd>
      </dl>
      {source.sentence ? (
        <>
          <h3>근거 문장(원문)</h3>
          <blockquote>{source.sentence}</blockquote>
        </>
      ) : null}
      {chunkText ? (
        <>
          <h3>자료 발췌</h3>
          <blockquote className="chunk-text">{chunkText}</blockquote>
        </>
      ) : null}
      {href ? (
        <p>
          <a href={href} target="_blank" rel="noopener noreferrer">{sourceLinkLabel(source.docTitle, '제조사 ')}</a>
        </p>
      ) : (
        <p className="muted">공식 링크를 확인할 수 없습니다.</p>
      )}
    </aside>
  );
}
