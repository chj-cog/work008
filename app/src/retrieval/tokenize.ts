/**
 * 검색용 토큰화 (docs/rag.md §4).
 * 한국어: 형태소 분석기 없이 동작하도록 **한글 음절 2-gram**을 쓴다. 영문·숫자 혼합 토큰은 소문자로 통일해 보존한다.
 * 오류 코드는 별도 규칙으로 추출·정규화(대문자, 하이픈·공백·밑줄 제거)한다.
 * 선택 이유와 한계는 docs/rag.md §4.1 참조.
 */

const HANGUL = /[가-힣]+/g;
const ALNUM = /[a-z0-9]+(?:[-_.][a-z0-9]+)*/g;

/** 숫자+영문 조합이 오류 코드가 아니라 단위인 경우 */
const UNIT_LIKE = new Set(['KG', 'CM', 'MM', 'ML', 'HZ', 'DB', 'GB', 'MB', 'KB', 'KW', 'PM', 'AM', 'ST', 'ND', 'RD', 'TH']);
/** 대문자 두 글자 단독이 코드가 아니라 일반 약어인 경우 */
const ACRONYM_LIKE = new Set(['TV', 'AC', 'PC', 'LG', 'OK', 'DC', 'AI', 'ID', 'UI', 'OS', 'NO', 'AM', 'PM', 'AS', 'QR']);

export function normalizeErrorCode(code: string): string {
  return code.toUpperCase().replace(/[\s_-]+/g, '');
}

/**
 * 텍스트에서 오류 코드 후보를 추출해 정규화한다(중복 제거, 등장 순서).
 * 패턴: ① 영문 1~3자 + (하이픈) + 숫자로 시작하는 영숫자(E1, E-21, ZZ-9Q4)
 *       ② 대문자 영문 + 공백 + 숫자(E 21)  ③ 숫자 1~2자 + 영문 1~2자(4E)  ④ 대문자 두 글자 단독(UE, 뒤에 숫자가 이어지면 ①·②로 처리)
 * 추출만으로는 실제 오류 코드임을 보장하지 않는다. 청크의 코드와 정확히 일치할 때만 의미가 있다.
 */
export function extractErrorCodes(text: string): string[] {
  const t = text.normalize('NFKC');
  const found: string[] = [];
  const add = (raw: string) => {
    const n = normalizeErrorCode(raw);
    if (n.length >= 2 && !found.includes(n)) found.push(n);
  };
  for (const m of t.matchAll(/(?<![A-Za-z0-9])([A-Za-z]{1,3})-?(\d[A-Za-z0-9]{0,3})(?![A-Za-z0-9])/g)) add(`${m[1]}${m[2]}`);
  for (const m of t.matchAll(/(?<![A-Za-z0-9])([A-Z]{1,3}) (\d[A-Za-z0-9]{0,3})(?![A-Za-z0-9])/g)) add(`${m[1]}${m[2]}`);
  for (const m of t.matchAll(/(?<![A-Za-z0-9])(\d{1,2}[A-Za-z]{1,2})(?![A-Za-z0-9])/g)) {
    const code = m[1] as string;
    if (!UNIT_LIKE.has(code.replace(/^\d+/, '').toUpperCase())) add(code);
  }
  for (const m of t.matchAll(/(?<![A-Za-z0-9])([A-Z]{2})(?![A-Za-z0-9]|[-\s]?\d)/g)) {
    if (!ACRONYM_LIKE.has(m[1] as string)) add(m[1] as string);
  }
  return found;
}

export const codeToken = (normalizedCode: string): string => `#code:${normalizedCode}`;

/**
 * 텍스트 → 토큰 목록(중복 포함, 빈도 계산용).
 * - 한글 연속 구간(2자 이상): 2-gram. 1자 구간은 공백으로 구분된 단독 단어일 때만 유지(조사 오탐 방지)
 * - 영문·숫자: 소문자 토큰 그대로 + 하이픈/밑줄/점 제거본(E-21 → e-21, e21)
 * - 불용어: 구간(단어) 전체가 불용어이면 제외
 * - 추출된 오류 코드마다 `#code:<정규화코드>` 토큰을 추가한다
 */
export function tokenize(text: string, stopwords: ReadonlySet<string>, extraCodes: readonly string[] = []): string[] {
  const tokens: string[] = [];
  const normalized = text.normalize('NFKC').toLowerCase();
  for (const word of normalized.split(/\s+/)) {
    if (!word) continue;
    for (const seg of word.match(HANGUL) ?? []) {
      if (stopwords.has(seg)) continue;
      if (seg.length === 1) {
        if (word.length === 1) tokens.push(seg);
        continue;
      }
      for (let i = 0; i < seg.length - 1; i++) tokens.push(seg.slice(i, i + 2));
    }
    for (const tok of word.match(ALNUM) ?? []) {
      if (stopwords.has(tok)) continue;
      tokens.push(tok);
      const joined = tok.replace(/[-_.]/g, '');
      if (joined !== tok && joined.length > 0) tokens.push(joined);
    }
  }
  const codes = new Set([...extractErrorCodes(text), ...extraCodes.map(normalizeErrorCode)]);
  for (const c of codes) tokens.push(codeToken(c));
  return tokens;
}
