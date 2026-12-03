import { useCallback, useEffect, useState } from 'react';
import { EvaluationService, type DataOrigin, type EvidenceLookup, type EvaluationRecord, type LlmJudge } from '../../evaluation';
import type { AppStorage } from '../../storage';
import type { ChatMessage, Product, UserFeedback } from '../../types';
import { EvalDashboardView } from './EvalDashboardView';

export interface EvalDashboardProps {
  storage: AppStorage;
  products: readonly Product[];
  /** Judge가 설정되어 있을 때만 전달(API 설정이 있어야 함). 없으면 Judge 실행 버튼을 숨긴다. */
  judge?: Pick<LlmJudge, 'judge'> | null;
  evidenceOf: EvidenceLookup;
  defaultOrigin?: DataOrigin;
  onBack?: () => void;
  notice?: string;
  newId?: () => string;
  now?: () => Date;
}

interface Loaded {
  records: EvaluationRecord[];
  feedback: UserFeedback[];
  skipped: number;
  error: string | null;
}

export function EvalDashboard(props: EvalDashboardProps) {
  const { storage, products, judge } = props;
  const [data, setData] = useState<Loaded | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let alive = true;
    void Promise.all([storage.evaluations.list(), storage.feedback.list()])
      .then(([records, feedback]) => alive && setData({ records, feedback, skipped: storage.evaluations.lastSkipped(), error: null }))
      .catch(() => alive && setData({ records: [], feedback: [], skipped: 0, error: '평가 기록을 불러오지 못했습니다.' }));
    return () => {
      alive = false;
    };
  }, [storage, version]);

  const productName = (id: string) => products.find((p) => p.id === id)?.displayName ?? id;
  const service = new EvaluationService(storage.evaluations, judge ?? null);

  const findMessage = async (messageId: string): Promise<{ message: ChatMessage; question: string } | null> => {
    for (const c of await storage.conversations.listAllConversations()) {
      const msgs = await storage.conversations.listMessages(c.id);
      const i = msgs.findIndex((m) => m.id === messageId);
      if (i < 0) continue;
      const prevUser = msgs.slice(0, i).reverse().find((m) => m.role === 'user');
      return { message: msgs[i] as ChatMessage, question: prevUser?.content ?? '' };
    }
    return null;
  };

  const onJudge = judge
    ? async (messageId: string): Promise<string | null> => {
        const found = await findMessage(messageId);
        const rec = data?.records.find((r) => r.messageId === messageId);
        const product = products.find((p) => p.id === rec?.productId);
        if (!found || !product) return '이 메시지의 대화 기록 또는 제품 정보를 찾을 수 없어 평가할 수 없습니다(삭제되었을 수 있음).';
        try {
          const runs = await service.judgeStored({ messageId, message: found.message, question: found.question, product, evidence: props.evidenceOf });
          const err = runs.find((r) => r.status === 'error');
          return err && err.status === 'error' ? `Judge 평가에 실패했습니다(${err.errorCode}). 점수는 기록하지 않았습니다.` : null;
        } catch {
          return 'Judge 평가 중 오류가 발생했습니다.';
        }
      }
    : undefined;

  const onReview = async (messageId: string, input: Parameters<EvaluationService['addReview']>[1]): Promise<string | null> => {
    const id = props.newId ? props.newId() : `rv-${Date.now().toString(36)}`;
    try {
      const r = await service.addReview(messageId, input, { id, now: props.now ? props.now() : new Date() });
      return r.ok ? null : r.error;
    } catch {
      return '사람 평가를 저장하지 못했습니다. 저장 공간을 확인해 주세요.';
    }
  };

  if (!data) return <p className="page muted">평가 기록을 불러오는 중…</p>;
  return (
    <>
      {props.onBack ? (
        <p className="page">
          <button type="button" onClick={props.onBack}>← 돌아가기</button>
        </p>
      ) : null}
      {data.error ? <p className="banner banner-error" role="alert">{data.error}</p> : null}
      <EvalDashboardView
        records={data.records}
        feedback={data.feedback}
        productName={productName}
        onReload={reload}
        onReview={onReview}
        {...(onJudge ? { onJudge } : {})}
        {...(props.defaultOrigin ? { defaultOrigin: props.defaultOrigin } : {})}
        {...(props.notice ? { notice: props.notice } : {})}
        skipped={data.skipped}
      />
    </>
  );
}
