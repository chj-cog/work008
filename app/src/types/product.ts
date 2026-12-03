/** 제품 카탈로그 타입 (docs/data.md §2). */

export const SUPPORT_STATUSES = ['supported', 'planned', 'on_hold'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

export interface Product {
  /** productId = `<manufacturer>-<정규화한 modelName>` (products/productId.ts) */
  id: string;
  manufacturer: string;
  category: string;
  /** 정확한 모델명 원문 */
  modelName: string;
  displayName: string;
  officialUrl: string;
  /** YYYY-MM-DD */
  verifiedAt: string;
  supportStatus: SupportStatus;
  statusNote?: string;
}
