/** 평가 데이터 구분 dev_web(개발용·미검증 웹자료): 가상·운영과 합산하지 않고 경고를 표시한다. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DATA_ORIGINS, summarize, type EvaluationRecord } from '../src/evaluation';
import { EvalDashboardView } from '../src/ui/eval/EvalDashboardView';
import { makeRecord } from './helpers/evalFixtures';

const render = (records: EvaluationRecord[], over: Partial<Parameters<typeof EvalDashboardView>[0]> = {}) =>
  renderToStaticMarkup(<EvalDashboardView records={records} feedback={[]} productName={(id) => id} {...over} />);

describe('dev_web 평가 구분', () => {
  it('데이터 구분에 dev_web이 있고 운영·가상과 별도로 집계된다', () => {
    expect(DATA_ORIGINS).toContain('dev_web');
    const recs = [makeRecord({ origin: 'dev_web' }), makeRecord({ origin: 'dev_web' }), makeRecord({ origin: 'fixture' }), makeRecord({ origin: 'operational' })];
    expect(summarize(recs.filter((r) => r.origin === 'dev_web'), 'dev_web').total).toBe(2);
    expect(summarize(recs.filter((r) => r.origin === 'operational'), 'operational').total).toBe(1);
  });

  it('dev_web 기록이 없고 기본 구분도 아니면 탭이 나타나지 않는다(운영 화면 변화 없음)', () => {
    const html = render([makeRecord({ origin: 'operational' })]);
    expect(html).not.toContain('개발용·미검증 웹자료');
  });

  it('dev_web 기록이 있으면 탭과 "공식 자료 기반 품질이 아님" 경고가 표시된다', () => {
    const recs = [makeRecord({ origin: 'dev_web' })];
    const html = render(recs, { defaultOrigin: 'dev_web' });
    expect(html).toContain('개발용·미검증 웹자료 (1)');
    expect(html).toContain('제조사 공식 자료 기반 품질이나 공개 가능 여부를 뜻하지 않으며');
    expect(html).toContain('운영 결과와 합산하지 않습니다');
    expect(render(recs)).toContain('개발용·미검증 웹자료 (1)');
  });
});
