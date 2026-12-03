/**
 * 답변 속 수치·단위 추출과 비교(필수 조건 검증용). 특정 값·제품을 모르는 범용 코드다.
 * 같은 차원(시간·길이·질량·부피·온도)의 동등한 표기(30분=0.5시간=1800초, "삼십 분", "반 시간")는 같은 값으로 본다.
 * 한계: 복합 표현(예: "5분 간격으로 6번")의 의미는 해석하지 않는다. 차원이 다른 숫자는 비교하지 않는다.
 */
import type { ConditionQuantity } from '../types';

type Dim = 'time' | 'length' | 'mass' | 'volume' | 'temperature' | 'percent' | 'count:개' | 'count:회' | 'count:번' | 'count:장';
interface UnitDef {
  dim: Dim;
  /** 차원 기준 단위로 바꾸는 배수 */
  factor: number;
  names: string[];
}

const UNITS: UnitDef[] = [
  { dim: 'time', factor: 1, names: ['초', 'sec', 'secs', 'second', 'seconds', 's'] },
  { dim: 'time', factor: 60, names: ['분', 'min', 'mins', 'minute', 'minutes'] },
  { dim: 'time', factor: 3600, names: ['시간', 'h', 'hr', 'hrs', 'hour', 'hours'] },
  { dim: 'length', factor: 1, names: ['mm', '밀리미터'] },
  { dim: 'length', factor: 10, names: ['cm', '센티미터', '센티'] },
  { dim: 'length', factor: 1000, names: ['m', '미터'] },
  { dim: 'mass', factor: 1, names: ['g', '그램'] },
  { dim: 'mass', factor: 1000, names: ['kg', '킬로그램', '킬로'] },
  { dim: 'volume', factor: 1, names: ['ml', '밀리리터'] },
  { dim: 'volume', factor: 1000, names: ['l', '리터'] },
  { dim: 'temperature', factor: 1, names: ['℃', '°c', '도'] },
  { dim: 'percent', factor: 1, names: ['%', '퍼센트'] },
  { dim: 'count:개', factor: 1, names: ['개'] },
  { dim: 'count:회', factor: 1, names: ['회'] },
  { dim: 'count:번', factor: 1, names: ['번'] },
  { dim: 'count:장', factor: 1, names: ['장'] },
];

const BY_NAME = new Map<string, UnitDef>();
for (const u of UNITS) for (const n of u.names) BY_NAME.set(n.toLowerCase(), u);

export function isKnownUnit(unit: string): boolean {
  return BY_NAME.has(unit.trim().toLowerCase());
}

export function toBase(value: number, unit: string): { dim: string; base: number } | null {
  const u = BY_NAME.get(unit.trim().toLowerCase());
  return u ? { dim: u.dim, base: value * u.factor } : null;
}

export type Qualifier = 'at_least' | 'at_most' | 'approx' | null;

export interface FoundQuantity {
  start: number;
  end: number;
  raw: string;
  dim: string;
  /** 차원 기준 단위로 환산한 값 */
  base: number;
  qualifier: Qualifier;
}

const SINO: Record<string, number> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const NATIVE: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };

/** "삼십오" → 35, "십" → 10, "이백" → 200 (999까지). 해석할 수 없으면 null */
export function parseSino(s: string): number | null {
  if (!/^[일이삼사오육칠팔구십백]+$/.test(s)) return null;
  let total = 0;
  let cur = 0;
  for (const ch of s) {
    if (ch === '십') {
      total += (cur || 1) * 10;
      cur = 0;
    } else if (ch === '백') {
      total += (cur || 1) * 100;
      cur = 0;
    } else cur = SINO[ch] as number;
  }
  return total + cur;
}

const UNIT_ALT = [...BY_NAME.keys()]
  .filter((n) => n !== '%')
  .sort((a, b) => b.length - a.length)
  .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
// 숫자 + 단위. 영문 단위는 뒤에 영문자가 이어지지 않아야 한다(예: "5min" O, "5model" X).
const NUM_UNIT = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT_ALT}|%)(?![A-Za-z])`, 'giu');
const SINO_UNIT = /([일이삼사오육칠팔구십백]+)\s*(분|시간|초)/gu;
const NATIVE_HOUR = /(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시간(\s*반)?/gu;
const HALF_HOUR = /반\s*시간/gu;

function qualifierAround(text: string, start: number, end: number): Qualifier {
  const after = text.slice(end, end + 8);
  const before = text.slice(Math.max(0, start - 4), start);
  if (/^\s*(?:이상|초과)/.test(after) || /최소\s*$/.test(before)) return 'at_least';
  if (/^\s*(?:이내|이하|미만)/.test(after) || /최대\s*$/.test(before)) return 'at_most';
  if (/^\s*(?:정도|쯤|가량|안팎)/.test(after) || /약\s*$/.test(before)) return 'approx';
  return null;
}

/** 텍스트에서 수치+단위를 모두 찾는다. 같은 차원이 공백만으로 이어진 표현(1시간 30분)은 합산한다. */
export function extractQuantities(text: string): FoundQuantity[] {
  const raw: Omit<FoundQuantity, 'qualifier'>[] = [];
  const taken: [number, number][] = [];
  const overlaps = (s: number, e: number) => taken.some(([a, b]) => s < b && e > a);
  const push = (s: number, e: number, rawText: string, value: number, unit: string) => {
    const b = toBase(value, unit);
    if (!b || overlaps(s, e)) return;
    taken.push([s, e]);
    raw.push({ start: s, end: e, raw: rawText, dim: b.dim, base: b.base });
  };
  for (const m of text.matchAll(NATIVE_HOUR)) {
    const v = (NATIVE[m[1] as string] as number) + (m[2] ? 0.5 : 0);
    push(m.index as number, (m.index as number) + m[0].length, m[0], v, '시간');
  }
  for (const m of text.matchAll(HALF_HOUR)) push(m.index as number, (m.index as number) + m[0].length, m[0], 0.5, '시간');
  for (const m of text.matchAll(NUM_UNIT)) push(m.index as number, (m.index as number) + m[0].length, m[0], Number(m[1]), m[2] as string);
  for (const m of text.matchAll(SINO_UNIT)) {
    const n = parseSino(m[1] as string);
    if (n !== null) push(m.index as number, (m.index as number) + m[0].length, m[0], n, m[2] as string);
  }
  raw.sort((a, b) => a.start - b.start);
  // 인접한 같은 차원(시간) 합산: 1시간 30분
  const merged: Omit<FoundQuantity, 'qualifier'>[] = [];
  for (const q of raw) {
    const prev = merged[merged.length - 1];
    if (prev && prev.dim === 'time' && q.dim === 'time' && /^\s*$/.test(text.slice(prev.end, q.start)) && q.base < prev.base) {
      merged[merged.length - 1] = { start: prev.start, end: q.end, raw: text.slice(prev.start, q.end), dim: 'time', base: prev.base + q.base };
    } else merged.push(q);
  }
  return merged.map((q) => ({ ...q, qualifier: qualifierAround(text, q.start, q.end) }));
}

export type QuantityMatch = 'match' | 'mismatch' | 'uncertain' | 'other_dim';

const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** 답변에서 찾은 수치가 요구 수치를 충족하는지. 차원이 다르면 other_dim(무관한 숫자). */
export function compareQuantity(found: FoundQuantity, req: ConditionQuantity): QuantityMatch {
  const r = toBase(req.value, req.unit);
  if (!r || r.dim !== found.dim) return 'other_dim';
  const cmp = req.comparison ?? 'exact';
  const eq = same(found.base, r.base);
  const q = found.qualifier;
  if (cmp === 'exact') {
    if (!eq) return 'mismatch';
    return q === null ? 'match' : 'uncertain'; // "30분 이상", "약 30분"은 같은 값이라도 정확한 요구를 증명하지 못한다
  }
  if (cmp === 'at_least') {
    if (q === 'at_most') return 'mismatch';
    if (found.base < r.base && !eq) return 'mismatch';
    return q === 'approx' && eq ? 'uncertain' : 'match';
  }
  if (q === 'at_least') return 'mismatch';
  if (found.base > r.base && !eq) return 'mismatch';
  return q === 'approx' && eq ? 'uncertain' : 'match';
}
