import { describe, expect, it } from 'vitest';
import { SseParser } from '../src/api';

const enc = new TextEncoder();

describe('SseParser', () => {
  it('한 청크에 여러 이벤트가 있어도 모두 확정한다', () => {
    const p = new SseParser();
    const ev = p.push(enc.encode('data: a\n\ndata: b\n\ndata: [DONE]\n\n'));
    expect(ev.map((e) => e.data)).toEqual(['a', 'b', '[DONE]']);
  });

  it('이벤트가 여러 청크에 걸쳐도 이어 붙인다 (네트워크 경계 ≠ 이벤트 경계)', () => {
    const p = new SseParser();
    expect(p.push(enc.encode('data: {"x"'))).toEqual([]);
    expect(p.push(enc.encode(':1}\n'))).toEqual([]);
    expect(p.push(enc.encode('\n')).map((e) => e.data)).toEqual(['{"x":1}']);
  });

  it('한글(3바이트 UTF-8)이 청크 사이에서 잘려도 깨지지 않는다', () => {
    const bytes = enc.encode('data: 안녕하세요\n\n');
    for (let cut = 1; cut < bytes.length; cut++) {
      const p = new SseParser();
      const out = [...p.push(bytes.slice(0, cut)), ...p.push(bytes.slice(cut))];
      expect(out.map((e) => e.data)).toEqual(['안녕하세요']);
    }
  });

  it('CRLF, 단독 CR, 청크 끝에서 쪼개진 CRLF를 처리한다', () => {
    const p = new SseParser();
    const out = [...p.push(enc.encode('data: a\r')), ...p.push(enc.encode('\n\r\n')), ...p.push(enc.encode('data: b\r\r')), ...p.flush()];
    expect(out.map((e) => e.data)).toEqual(['a', 'b']);
  });

  it('주석 줄(keep-alive)은 무시하고, 여러 data 줄은 개행으로 잇는다', () => {
    const p = new SseParser();
    const out = p.push(enc.encode(': ping\n\ndata: l1\ndata: l2\n\n'));
    expect(out.map((e) => e.data)).toEqual(['l1\nl2']);
  });

  it('flush는 개행·빈 줄 없이 끝난 마지막 이벤트를 잃지 않는다', () => {
    const p = new SseParser();
    expect(p.push(enc.encode('data: last'))).toEqual([]);
    expect(p.flush().map((e) => e.data)).toEqual(['last']);
  });

  it('event/id 필드와 BOM을 처리한다', () => {
    const p = new SseParser();
    const out = p.push(enc.encode('﻿event: error\nid: 7\ndata: x\n\n'));
    expect(out).toEqual([{ event: 'error', data: 'x', id: '7' }]);
  });
});
