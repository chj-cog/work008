import { useMemo, useState } from 'react';
import { candidateModels, SUPPORT_LABEL, type RegisteredEntry } from '../../products/registry';
import { distinctCategories, distinctManufacturers, visibleProducts } from '../../products/catalog';
import type { RegisteredProduct } from '../../storage';
import type { Product } from '../../types';
import { StatusBadge } from '../components/StatusBadge';
import { categoryLabel, manufacturerLabel } from '../labels';

export interface ProductPanelProps {
  products: readonly Product[];
  registeredRaw: readonly RegisteredProduct[];
  entries: readonly RegisteredEntry[];
  selectedId: string | null;
  onSelect: (productId: string) => void;
  onRegister: (productId: string) => void;
  onRemove: (productId: string) => void;
}

const tone = (s: Product['supportStatus']) => (s === 'supported' ? 'ok' : s === 'planned' ? 'warn' : 'off');

/** 제품 등록·관리: 제조사 → 제품군 → 모델 검색·선택. 같은 제조사·제품군의 다른 모델을 자동으로 고르지 않는다. */
export function ProductPanel(props: ProductPanelProps) {
  const { products, registeredRaw, entries, selectedId, onSelect, onRegister, onRemove } = props;
  const [manufacturer, setManufacturer] = useState('');
  const [category, setCategory] = useState('');
  const [text, setText] = useState('');
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const shown = useMemo(() => visibleProducts(products), [products]);
  const manufacturers = distinctManufacturers(shown);
  const categories = distinctCategories(shown, manufacturer || undefined);
  const results = candidateModels(products, { manufacturer, category, text }, registeredRaw);

  return (
    <section className="product-panel" aria-labelledby="myproducts-title">
      <h2 id="myproducts-title">내 제품</h2>
      {entries.length === 0 ? (
        <p className="muted">등록한 제품이 없습니다. 아래에서 모델을 찾아 등록하세요.</p>
      ) : (
        <ul className="registered-list">
          {entries.map((e) => (
            <li key={e.productId} className={e.productId === selectedId ? 'registered selected' : 'registered'}>
              <button type="button" className="link-btn" onClick={() => onSelect(e.productId)} aria-current={e.productId === selectedId ? 'true' : undefined}>
                <strong>{e.product?.displayName ?? e.productId}</strong>
                <span className="muted">{e.product ? `${manufacturerLabel(e.product.manufacturer)} · ${categoryLabel(e.product.category)} · ${e.product.modelName}` : '제품 데이터에서 찾을 수 없음'}</span>
              </button>
              <StatusBadge tone={e.product ? tone(e.product.supportStatus) : 'off'}>{e.product ? SUPPORT_LABEL[e.product.supportStatus] : '확인 불가'}</StatusBadge>
              {pendingRemove === e.productId ? (
                <span className="confirm">
                  이 제품의 대화·피드백도 함께 삭제됩니다.
                  <button type="button" className="danger" onClick={() => { onRemove(e.productId); setPendingRemove(null); }}>삭제</button>
                  <button type="button" onClick={() => setPendingRemove(null)}>취소</button>
                </span>
              ) : (
                <button type="button" aria-label={`${e.product?.displayName ?? e.productId} 등록 삭제`} onClick={() => setPendingRemove(e.productId)}>삭제</button>
              )}
            </li>
          ))}
        </ul>
      )}

      <h3>제품 등록</h3>
      {shown.length === 0 ? (
        <p className="muted">등록할 수 있는 제품이 없습니다(데이터 준비 중).</p>
      ) : (
        <div className="register-form">
          <label>
            제조사
            <select value={manufacturer} onChange={(e) => { setManufacturer(e.target.value); setCategory(''); }}>
              <option value="">전체</option>
              {manufacturers.map((m) => <option key={m} value={m}>{manufacturerLabel(m)}</option>)}
            </select>
          </label>
          <label>
            제품군
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">전체</option>
              {categories.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
            </select>
          </label>
          <label>
            모델명 검색
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="정확한 모델명을 입력" autoComplete="off" />
          </label>
          {results.length === 0 ? (
            <p className="muted">조건에 맞는 모델이 없습니다. 모델명을 정확히 입력했는지 확인해 주세요.</p>
          ) : (
            <ul className="candidate-list" aria-label="등록 가능한 모델">
              {results.map((p) => (
                <li key={p.id}>
                  <span>
                    <strong>{p.displayName}</strong>
                    <span className="muted"> {p.modelName}</span>
                  </span>
                  <StatusBadge tone={tone(p.supportStatus)}>{SUPPORT_LABEL[p.supportStatus]}</StatusBadge>
                  <button type="button" onClick={() => onRegister(p.id)}>등록</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
