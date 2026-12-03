import { productsByStatus } from '../products/catalog';
import type { LoadState } from '../data/loader';
import type { ApiConnectionStatus, Product } from '../types';
import { StatusBadge } from './components/StatusBadge';
import { categoryLabel, manufacturerLabel } from './labels';

export interface HomePageProps {
  /** 'loading'은 데이터 로드 전 상태 */
  loadState: LoadState | 'loading';
  products: Product[];
  errorCount: number;
  apiStatus: ApiConnectionStatus;
  apiConfigured: boolean;
  onOpenSettings: () => void;
}

function ProductItem({ product, note }: { product: Product; note?: string }) {
  return (
    <li className="product-item">
      <strong>{product.displayName}</strong>
      <span className="muted">
        {manufacturerLabel(product.manufacturer)} · {categoryLabel(product.category)} · {product.modelName}
      </span>
      {note ? <StatusBadge tone="warn">{note}</StatusBadge> : null}
    </li>
  );
}

function RegistrationSection(props: Pick<HomePageProps, 'loadState' | 'products' | 'errorCount'>) {
  const { loadState, products, errorCount } = props;

  if (loadState === 'loading') return <p>제품 정보를 불러오는 중입니다…</p>;
  if (loadState === 'error') {
    return <p role="alert">제품 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</p>;
  }
  if (loadState === 'invalid') {
    return <p role="alert">제품 데이터 검증에 실패했습니다 (오류 {errorCount}건). 제품 목록을 표시하지 않습니다.</p>;
  }

  const supported = productsByStatus(products, 'supported');
  const planned = productsByStatus(products, 'planned');
  return (
    <>
      {supported.length === 0 ? (
        <p>현재 지원 중인 제품이 없습니다. 지원 제품의 공식 자료를 준비하고 있습니다.</p>
      ) : (
        <ul className="product-list">
          {supported.map((p) => (
            <ProductItem key={p.id} product={p} />
          ))}
        </ul>
      )}
      {planned.length > 0 ? (
        <>
          <h3>지원 예정</h3>
          <p className="muted">검증된 자료가 확보되기 전에는 답변을 제공하지 않습니다.</p>
          <ul className="product-list">
            {planned.map((p) => (
              <ProductItem key={p.id} product={p} note="지원 예정" />
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

export function HomePage(props: HomePageProps) {
  const { apiStatus, apiConfigured, onOpenSettings } = props;
  return (
    <main className="page">
      <header>
        <h1>Manual AI</h1>
        <p>
          가전제품 통합 사용설명서 챗봇. 제조사 공식 자료를 검색해 근거 기반으로 답하고, 출처를 직접 확인할 수 있게
          합니다.
        </p>
      </header>

      <section aria-labelledby="register-title">
        <h2 id="register-title">제품 등록</h2>
        <RegistrationSection loadState={props.loadState} products={props.products} errorCount={props.errorCount} />
      </section>

      <section aria-labelledby="api-title">
        <h2 id="api-title">AI 연결 상태</h2>
        <p>
          {apiStatus === 'connected' ? (
            <StatusBadge tone="ok">API 연결됨</StatusBadge>
          ) : apiStatus === 'checking' ? (
            <StatusBadge tone="warn">API 확인 중</StatusBadge>
          ) : (
            <StatusBadge tone="off">API 미연결</StatusBadge>
          )}
        </p>
        <p className="muted">
          {apiConfigured
            ? 'API 주소가 설정되어 있습니다. 설정 화면에서 연결을 확인할 수 있습니다.'
            : 'API 주소가 설정되지 않았습니다. 설정 화면에서 주소와 모델명을 입력하세요.'}
        </p>
        <button type="button" onClick={onOpenSettings}>
          설정 열기
        </button>
      </section>
    </main>
  );
}
