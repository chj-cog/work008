/**
 * SSE(Server-Sent Events) 파서. 네트워크 청크 경계와 이벤트 경계를 분리한다.
 * - 바이트 → UTF-8는 TextDecoder(stream: true)로 디코드하므로 한글 등 멀티바이트 문자가 청크 사이에서 잘려도 안전하다.
 * - 줄 구분자 \n, \r\n, \r (청크 끝의 \r은 다음 청크의 \n과 합쳐질 수 있어 보류한다).
 * - 빈 줄에서 이벤트를 확정한다. 한 청크에 여러 이벤트가 있거나 한 이벤트가 여러 청크에 걸쳐도 처리한다.
 */
export interface SseEvent {
  event: string | null;
  /** 여러 data 줄은 \n으로 이어 붙인다 */
  data: string;
  id: string | null;
}

export class SseParser {
  private readonly decoder = new TextDecoder('utf-8');
  private buffer = '';
  private started = false;
  private dataLines: string[] = [];
  private hasData = false;
  private eventName: string | null = null;
  private lastId: string | null = null;

  /** 바이트 청크를 넣고, 이 청크로 확정된 이벤트를 돌려준다. */
  push(chunk: Uint8Array): SseEvent[] {
    return this.pushText(this.decoder.decode(chunk, { stream: true }));
  }

  /** 문자열 청크를 넣는다(테스트·폴백용). */
  pushText(text: string): SseEvent[] {
    let t = text;
    if (!this.started) {
      this.started = true;
      if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
    }
    this.buffer += t;
    const events: SseEvent[] = [];
    for (;;) {
      const m = /[\r\n]/.exec(this.buffer);
      if (!m) break;
      const i = m.index;
      if (this.buffer[i] === '\r' && i === this.buffer.length - 1) break; // \r\n이 둘로 쪼개졌을 수 있다
      const line = this.buffer.slice(0, i);
      this.buffer = this.buffer.slice(this.buffer[i] === '\r' && this.buffer[i + 1] === '\n' ? i + 2 : i + 1);
      const ev = this.handleLine(line);
      if (ev) events.push(ev);
    }
    return events;
  }

  /**
   * 스트림이 끝났을 때 호출한다. 마지막 줄이 개행 없이 끝났거나 빈 줄 없이 끝난 이벤트를 확정한다
   * (SSE 사양은 버리지만, 마지막 data를 잃지 않도록 관대하게 처리한다).
   */
  flush(): SseEvent[] {
    const tail = this.decoder.decode();
    const events = tail ? this.pushText(tail) : [];
    if (this.buffer.length > 0) {
      const line = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      const ev = this.handleLine(line);
      if (ev) events.push(ev);
    }
    const last = this.dispatch();
    if (last) events.push(last);
    return events;
  }

  private handleLine(line: string): SseEvent | null {
    if (line === '') return this.dispatch();
    if (line.startsWith(':')) return null; // 주석(keep-alive)
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') {
      this.dataLines.push(value);
      this.hasData = true;
    } else if (field === 'event') this.eventName = value;
    else if (field === 'id') this.lastId = value;
    return null;
  }

  private dispatch(): SseEvent | null {
    if (!this.hasData && this.eventName === null) return null;
    const ev: SseEvent = { event: this.eventName, data: this.dataLines.join('\n'), id: this.lastId };
    this.dataLines = [];
    this.hasData = false;
    this.eventName = null;
    return ev;
  }
}
