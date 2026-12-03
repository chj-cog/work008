/**
 * 모델이 답변 첫 줄에 적는 응답 유형 표시(`[응답유형: answered]`)를 분리한다.
 * 표시는 프로토콜이므로 사용자 화면에서는 제거한다. 표시가 없거나 알 수 없으면 유형은 null(미확인)이며 코드가 추정하지 않는다.
 * 스트리밍 중에는 첫 줄이 표시일 가능성이 있는 동안 출력을 보류한다.
 */
import { RESPONSE_TYPES, type ResponseType } from '../types';

const PREFIX = '[응답유형:';
const TAG_RE = /^\s*\[응답유형:\s*([A-Za-z_]+)\s*\]/;

function couldBecomeTag(raw: string): boolean {
  const s = raw.trimStart();
  if (s.length === 0) return true;
  if (s.length <= PREFIX.length) return PREFIX.startsWith(s);
  return s.startsWith(PREFIX) && !s.includes(']') && s.length < 48;
}

export class ResponseTagFilter {
  private raw = '';
  private shown = '';
  private mode: 'pending' | 'tagged' | 'plain' = 'pending';
  private tagLength = 0;
  /** 표시가 있었지만 4종에 없는 값이었는지 */
  unknownTag = false;
  type: ResponseType | null = null;

  /** 델타를 넣고, 새로 화면에 보여 줄 텍스트를 돌려준다. */
  push(delta: string): string {
    this.raw += delta;
    return this.update(false);
  }

  /** 스트림이 끝났을 때 보류 중이던 텍스트를 확정한다. */
  finish(): string {
    return this.update(true);
  }

  /** 지금까지 화면에 보여 줄 전체 텍스트 */
  get text(): string {
    return this.shown;
  }

  get rawText(): string {
    return this.mode === 'tagged' ? this.raw.slice(this.tagLength).replace(/^\s+/, '') : this.raw;
  }

  private update(final: boolean): string {
    if (this.mode === 'pending') {
      const m = TAG_RE.exec(this.raw);
      if (m) {
        this.mode = 'tagged';
        this.tagLength = m[0].length;
        const value = (m[1] as string).toLowerCase();
        const known = (RESPONSE_TYPES as readonly string[]).includes(value);
        this.type = known ? (value as ResponseType) : null;
        this.unknownTag = !known;
      } else if (!final && couldBecomeTag(this.raw)) {
        return '';
      } else {
        this.mode = 'plain';
      }
    }
    const display = this.rawText;
    const delta = display.slice(this.shown.length);
    this.shown = display;
    return delta;
  }
}

/** 완성된 텍스트에서 응답 유형 표시를 분리한다. */
export function parseResponseTag(raw: string): { type: ResponseType | null; text: string; unknownTag: boolean } {
  const f = new ResponseTagFilter();
  f.push(raw);
  f.finish();
  return { type: f.type, text: f.text, unknownTag: f.unknownTag };
}
