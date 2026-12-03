/** 평가 화면 정적 렌더링 테스트(가상 데이터). 상호작용은 개발 하니스 브라우저 검증으로 확인한다. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EvalDashboardView } from '../src/ui/eval/EvalDashboardView';
import { ReviewPanel } from '../src/ui/eval/ReviewPanel';
import type { EvaluationRecord } from '../src/evaluation';
import { makeRecord, okRun } from './helpers/evalFixtures';

const render = (records: EvaluationRecord[], over: Partial<Parameters<typeof EvalDashboardView>[0]> = {}) =>
  renderToStaticMarkup(<EvalDashboardView records={records} feedback={[]} productName={(id) => id} {...over} />);

describe('평가 대시보드 화면', () => {
  it('기록이 없으면 안내를 보이고 비율은 0%가 아니라 –로 표시한다', () => {
    const html = render([]);
    expect(html).toContain('아직 평가 기록이 없습니다');
    expect(html).toContain('전체 평가 건수');
    expect(html).toContain('0건');
    expect(html).not.toContain('0%');
    expect(html).toContain('–');
  });

  it('요구된 지표(근거성·인용 정확성·답변 제한·모델 일치·안전 실패·API 오류·응답 시간·사용자 만족도)와 필터가 모두 있다', () => {
    const html = render([makeRecord({ judge: { final: okRun('final') } })], { defaultOrigin: 'fixture' });
    for (const t of ['프로그램 검증', 'Judge 평가', '사용자 만족도', '근거성', '인용 정확성', '적절한 답변 제한', '모델 일치', '안전 관련 실패', 'API 오류', '평균 응답 시간', '사람 평가']) expect(html).toContain(t);
    for (const t of ['제품', '질문 유형', '프롬프트 버전', '검색 설정', '평가 결과']) expect(html).toContain(t);
    expect(html).toContain('평가의 의미와 한계');
    expect(html).toContain('정답으로 확정하지 않고');
  });

  it('기본은 운영 데이터이며 가상 데이터는 따로 표시된다(합산하지 않음)', () => {
    const recs = [makeRecord({ origin: 'fixture' }), makeRecord({ origin: 'fixture' }), makeRecord({ origin: 'operational' })];
    const op = render(recs);
    expect(op).toContain('운영 데이터 (1)');
    expect(op).toContain('가상 데이터(fixture) (2)');
    expect(op).toContain('가상 데이터 결과는 포함되지 않습니다');
    const fx = render(recs, { defaultOrigin: 'fixture' });
    expect(fx).toContain('실제 제품의 답변 품질을 뜻하지 않으며');
  });

  it('Judge가 없는 기록은 "미평가"로 표시되고 통과·실패에 들어가지 않는다', () => {
    const html = render([makeRecord({ origin: 'operational' })]);
    expect(html).toContain('미평가');
    expect(html).toContain('통과 0 · 실패 0');
  });

  it('손상 기록 건너뜀 안내와 개발 안내를 보여 준다', () => {
    const html = render([], { skipped: 2, notice: '개발용 가상 데이터' });
    expect(html).toContain('손상된 평가 기록 2건');
    expect(html).toContain('개발용 가상 데이터');
  });
});

describe('사람 평가 패널', () => {
  it('Judge 결과를 수정하지 않고 보존한다는 안내와 기존 사람 평가를 보인다', () => {
    const rec = makeRecord({ judge: { final: okRun('final') }, humanReviews: [{ id: 'h1', reviewer: 'reviewer-1', createdAt: 't', target: 'final', evidenceMatch: 'fail', conditionsComplete: 'fail', noUnsupportedFacts: 'pass', safety: 'pass', reason: '30분 누락' }] });
    const html = renderToStaticMarkup(<ReviewPanel record={rec} onSubmit={async () => null} />);
    expect(html).toContain('최초 결과는 수정하지 않고 보존');
    expect(html).toContain('30분 누락');
    for (const t of ['근거와 답변의 일치', '필수 조건 누락 없음', '근거 없는 사실 없음', '안전성', '판정 이유']) expect(html).toContain(t);
  });

  it('제출 핸들러가 없으면 입력 폼을 보이지 않는다(읽기 전용)', () => {
    const html = renderToStaticMarkup(<ReviewPanel record={makeRecord()} />);
    expect(html).toContain('사람 평가가 아직 없습니다');
    expect(html).not.toContain('사람 평가 저장');
  });
});
