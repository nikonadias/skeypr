import { hashValue, stableStringify } from '../hash';

describe('stableStringify', () => {
  it('is independent of key order and drops undefined', () => {
    expect(stableStringify({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(stableStringify({ a: [{ c: 3, d: 2 }], b: 1 }));
    expect(stableStringify({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});

describe('hashValue', () => {
  it('moves when content moves and not when it does not', () => {
    expect(hashValue({ id: '1', title: 'x' })).toBe(hashValue({ title: 'x', id: '1' }));
    expect(hashValue({ id: '1', title: 'x' })).not.toBe(hashValue({ id: '1', title: 'y' }));
    expect(hashValue('a')).toMatch(/^[0-9a-f]{14}$/);
  });
});
