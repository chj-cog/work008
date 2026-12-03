import { describe, expect, it } from 'vitest';
import { computeChunksHash, sha256Hex, stableStringify } from '../src/data/hash';
import { buildFixture } from './fixtures/fake-dataset';

describe('computeChunksHash', () => {
  it('빈 배열의 해시는 sha256("[]")이다', async () => {
    expect(await computeChunksHash([])).toBe(await sha256Hex('[]'));
    expect(await computeChunksHash([])).toBe('4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
  });

  it('배열 순서와 무관하다', async () => {
    const { chunks } = await buildFixture();
    expect(await computeChunksHash([...chunks].reverse())).toBe(await computeChunksHash(chunks));
  });

  it('키 순서와 무관하다', () => {
    expect(stableStringify({ a: 1, b: { d: 1, c: 2 } })).toBe(stableStringify({ b: { c: 2, d: 1 }, a: 1 }));
  });

  it('내용이 바뀌면 해시가 바뀐다', async () => {
    const { chunks } = await buildFixture();
    const changed = structuredClone(chunks);
    changed[0]!.text += '!';
    expect(await computeChunksHash(changed)).not.toBe(await computeChunksHash(chunks));
  });
});
