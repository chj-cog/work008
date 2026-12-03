/**
 * productId 규칙 (docs/data.md §2): `<manufacturer>-<정규화한 modelName>`.
 * 정규화: 소문자, 영숫자 외 문자는 하이픈 하나로 치환, 앞뒤 하이픈 제거.
 * modelName 원문은 Product.modelName에 그대로 보존한다.
 */
export function normalizeModelName(modelName: string): string {
  return modelName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildProductId(manufacturer: string, modelName: string): string {
  return `${manufacturer}-${normalizeModelName(modelName)}`;
}
