import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HomePage, type HomePageProps } from '../src/ui/HomePage';
import { SettingsPage } from '../src/ui/SettingsPage';
import { buildFixture } from './fixtures/fake-dataset';

const base: HomePageProps = {
  loadState: 'empty',
  products: [],
  errorCount: 0,
  apiStatus: 'disconnected',
  apiConfigured: false,
  onOpenSettings: () => {},
};
const render = (p: Partial<HomePageProps>) => renderToStaticMarkup(<HomePage {...base} {...p} />);

describe('HomePage', () => {
  it('서비스명·소개·제품 등록·API 미연결·설정 진입 영역을 표시한다', () => {
    const html = render({});
    expect(html).toContain('Manual AI');
    expect(html).toContain('가전제품 통합 사용설명서 챗봇');
    expect(html).toContain('제품 등록');
    expect(html).toContain('API 미연결');
    expect(html).toContain('설정 열기');
  });

  it('지원 제품이 없으면 안내 문구를 표시한다 (빈 데이터)', () => {
    expect(render({})).toContain('현재 지원 중인 제품이 없습니다');
  });

  it('API 주소 미설정/설정 상태를 구분해 안내한다', () => {
    expect(render({ apiConfigured: false })).toContain('API 주소가 설정되지 않았습니다');
    expect(render({ apiConfigured: true })).toContain('API 주소가 설정되어 있습니다');
  });

  it('supported·planned는 구분해 표시하고 on_hold는 숨긴다', async () => {
    const { products } = await buildFixture();
    const html = render({ loadState: 'ready', products });
    expect(html).toContain('TC-100'); // supported
    expect(html).toContain('지원 예정'); // planned
    expect(html).toContain('TC-200');
    expect(html).not.toContain('TC-300'); // on_hold
  });

  it('planned만 있으면 "지원 중인 제품 없음"과 "지원 예정"을 함께 표시한다', async () => {
    const { products } = await buildFixture();
    const html = render({ loadState: 'ready', products: products.filter((p) => p.supportStatus === 'planned') });
    expect(html).toContain('현재 지원 중인 제품이 없습니다');
    expect(html).toContain('지원 예정');
  });

  it('검증 실패·로드 오류 시 제품 목록을 표시하지 않는다', async () => {
    const { products } = await buildFixture();
    const invalid = render({ loadState: 'invalid', products, errorCount: 3 });
    expect(invalid).toContain('검증에 실패');
    expect(invalid).not.toContain('TC-100');
    expect(render({ loadState: 'error' })).toContain('불러오지 못했습니다');
    expect(render({ loadState: 'loading' })).toContain('불러오는 중');
  });
});

describe('SettingsPage', () => {
  it('주소·모델명·키 입력과 저장 버튼을 표시하고 키는 password 필드다', () => {
    const html = renderToStaticMarkup(
      <SettingsPage initial={{ baseUrl: '', model: 'm', apiKey: '' }} onSave={() => true} onBack={() => {}} />,
    );
    expect(html).toContain('API 주소');
    expect(html).toContain('모델명');
    expect(html).toContain('type="password"');
    expect(html).toContain('저장');
  });
});
