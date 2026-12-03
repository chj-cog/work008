/** 화면 표시용 라벨. 값이 없는 slug는 원문 그대로 표시한다 (제조사·제품군은 데이터에서 도출). */
const MANUFACTURER_LABELS: Record<string, string> = { samsung: '삼성전자', lg: 'LG전자' };
const CATEGORY_LABELS: Record<string, string> = {
  washer: '세탁기',
  refrigerator: '냉장고',
  air_conditioner: '에어컨',
};

export const manufacturerLabel = (slug: string): string => MANUFACTURER_LABELS[slug] ?? slug;
export const categoryLabel = (slug: string): string => CATEGORY_LABELS[slug] ?? slug;
