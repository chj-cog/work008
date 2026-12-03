import { buildProductId, normalizeModelName } from '../../products/productId';
import { SUPPORT_STATUSES, type ValidationResult } from '../../types';
import {
  IssueCollector,
  isRecord,
  requireDate,
  requireEnum,
  requireString,
  requireUrl,
  trackUnique,
} from './primitives';

export interface CatalogOptions {
  /** 지정하면 manufacturer가 이 목록에 있어야 한다. 미지정이면 형식만 검사. */
  allowedManufacturers?: readonly string[];
  allowedCategories?: readonly string[];
}

/** products.json 형태·규칙 검증 (docs/data.md §2). 빈 배열은 정상. */
export function validateProducts(value: unknown, opts: CatalogOptions = {}): ValidationResult {
  const c = new IssueCollector();
  if (!Array.isArray(value)) {
    c.error('INVALID_TYPE', 'products', 'products는 배열이어야 합니다.');
    return c.result();
  }
  const seenIds = new Set<string>();
  const seenModels = new Set<string>();

  value.forEach((raw, i) => {
    const path = `products[${i}]`;
    if (!isRecord(raw)) {
      c.error('INVALID_TYPE', path, '제품 항목은 객체여야 합니다.');
      return;
    }
    const id = requireString(c, raw, 'id', path);
    const manufacturer = requireString(c, raw, 'manufacturer', path);
    const category = requireString(c, raw, 'category', path);
    const modelName = requireString(c, raw, 'modelName', path);
    requireString(c, raw, 'displayName', path);
    requireUrl(c, raw, 'officialUrl', path);
    requireDate(c, raw, 'verifiedAt', path);
    requireEnum(c, raw, 'supportStatus', path, SUPPORT_STATUSES, 'INVALID_SUPPORT_STATUS');
    if ('statusNote' in raw && raw.statusNote !== undefined && typeof raw.statusNote !== 'string') {
      c.error('INVALID_TYPE', `${path}.statusNote`, 'statusNote는 문자열이어야 합니다.');
    }

    trackUnique(c, seenIds, id, path);

    if (manufacturer && opts.allowedManufacturers && !opts.allowedManufacturers.includes(manufacturer)) {
      c.error('INVALID_ENUM', `${path}.manufacturer`, `허용되지 않은 제조사입니다: ${manufacturer}`);
    }
    if (category && opts.allowedCategories && !opts.allowedCategories.includes(category)) {
      c.error('INVALID_ENUM', `${path}.category`, `허용되지 않은 제품군입니다: ${category}`);
    }

    if (id && manufacturer && modelName) {
      const expected = buildProductId(manufacturer, modelName);
      if (id !== expected) {
        c.error('PRODUCT_ID_MISMATCH', `${path}.id`, `productId는 '${expected}'(제조사-정규화 모델명)이어야 합니다: ${id}`);
      }
      const key = `${manufacturer}|${normalizeModelName(modelName)}`;
      if (seenModels.has(key)) {
        c.error('DUPLICATE_MODEL_NAME', `${path}.modelName`, `같은 제조사에 중복된 모델명입니다: ${modelName}`);
      } else {
        seenModels.add(key);
      }
    }
  });
  return c.result();
}
