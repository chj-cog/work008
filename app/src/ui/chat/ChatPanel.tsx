import { useEffect, useRef, useState } from 'react';
import type { ChatState } from '../../chat/controller';
import { HOLD_NOTICE } from '../../chat/safeDisplay';
import { progressLabel, SCREEN_BANNERS, type Banner, type EmbedderBrief } from '../../chat/stateMessages';
import type { ChatMessage, FeedbackReason } from '../../types';
import { BannerView, MessageView } from './MessageView';

export interface ChatPanelProps {
  state: ChatState;
  /** 선택한 제품의 질문 가능 상태: null이면 질문 가능 */
  blocked: Banner | null;
  embedder: EmbedderBrief | null;
  maxQuestionChars: number;
  onSend: (question: string) => void;
  onCancel: () => void;
  onOpenSource: (message: ChatMessage, chunkId: string) => void;
  onFeedback: (messageId: string, rating: 'up' | 'down', extra: { reason?: FeedbackReason; comment?: string }) => void;
  onBannerAction: (a: NonNullable<Banner['action']>) => void;
}

const FOLLOW_UPS = ['더 자세히 알려 주세요.', '다른 방법이 있나요?', '주의할 점이 있나요?'];

export function ChatPanel(props: ChatPanelProps) {
  const { state, blocked, embedder, onSend, onCancel } = props;
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);
  const pending = state.pending;
  const last = state.messages[state.messages.length - 1];

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [state.messages.length, pending?.streamText, pending?.stage]);

  // 제품이나 대화가 바뀌면 입력 중이던 글은 비운다(다른 제품에 잘못 보내지 않도록).
  const scope = `${state.productId ?? ''}|${state.conversationId ?? ''}`;
  const [lastScope, setLastScope] = useState(scope);
  if (lastScope !== scope) {
    setLastScope(scope);
    setText('');
  }

  const submit = (q: string) => {
    if (pending || blocked || q.trim().length === 0) return;
    onSend(q);
    setText('');
  };

  const hold = pending?.policy !== 'immediate';
  return (
    <div className="chat">
      <div className="chat-log" aria-live="polite">
        {state.messages.length === 0 && !pending ? (
          <p className="muted empty-chat">{blocked ? '' : '이 제품에 대해 궁금한 점을 물어보세요. 답변은 공식 자료의 근거와 함께 제공됩니다.'}</p>
        ) : null}
        {state.messages.map((m) => (
          <MessageView key={m.id} message={m} feedback={state.feedback[m.id]} onOpenSource={props.onOpenSource} onFeedback={props.onFeedback} onBannerAction={props.onBannerAction} />
        ))}
        {pending ? (
          <div className="msg msg-assistant msg-pending" data-testid="pending" aria-busy="true">
            <p className="progress" role="status">{progressLabel(pending.stage, embedder, pending.policy)}</p>
            {hold && pending.stage !== 'starting' && pending.stage !== 'validating' ? <p className="muted small">{HOLD_NOTICE}</p> : null}
            {!hold && pending.streamText ? <p className="msg-text">{pending.streamText}</p> : null}
            {!hold && pending.streamText ? <p className="muted small">출처는 답변이 끝나고 검증된 뒤에 표시됩니다.</p> : null}
            <button type="button" onClick={onCancel}>생성 중지</button>
          </div>
        ) : null}
        {embedder?.status === 'error' ? <BannerView banner={SCREEN_BANNERS.model_download_failed} onAction={props.onBannerAction} /> : null}
        {state.storageNotice ? <p className="banner banner-warn" role="status">{state.storageNotice}</p> : null}
        <div ref={endRef} />
      </div>

      {!pending && last?.role === 'assistant' && last.status === 'complete' && !blocked ? (
        <div className="follow-ups" aria-label="이어서 질문하기">
          {FOLLOW_UPS.map((f) => <button key={f} type="button" onClick={() => submit(f)}>{f}</button>)}
        </div>
      ) : null}

      {blocked ? <BannerView banner={blocked} onAction={props.onBannerAction} /> : null}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
        <label className="sr-only" htmlFor="question">질문</label>
        <textarea
          id="question"
          value={text}
          rows={2}
          maxLength={props.maxQuestionChars}
          placeholder={blocked ? '질문할 수 없는 상태입니다' : '질문을 입력하세요 (Enter 전송, Shift+Enter 줄바꿈)'}
          disabled={blocked !== null}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit(text);
            }
          }}
        />
        <button type="submit" disabled={blocked !== null || pending !== null || text.trim().length === 0}>보내기</button>
      </form>
    </div>
  );
}
