import { describe, expect, test } from 'bun:test';
import { forget, MAX_RECENT, parseRecent, remember } from '../../src/recent.ts';

const hex = (n: number) => n.toString(16).padStart(64, '0');

describe('recent servers', () => {
  test('remember dedupes by pubkey, keeps the last printer and caps the list', () => {
    let list = remember([], hex(1), 1, 'office');
    list = remember(list, hex(2), 2);
    list = remember(list, hex(1).toUpperCase(), 3);
    expect(list.map((r) => r.pubkey)).toEqual([hex(1), hex(2)]);
    expect(list[0]).toMatchObject({ printer: 'office', used: 3 });
    expect(list[0].address.startsWith('nprofile1')).toBe(true);
    for (let i = 3; i < 10; i++) list = remember(list, hex(i), i);
    expect(list.length).toBe(MAX_RECENT);
    expect(forget(list, hex(9)).some((r) => r.pubkey === hex(9))).toBe(false);
  });

  test('parseRecent drops malformed input', () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent('not json')).toEqual([]);
    expect(parseRecent('{}')).toEqual([]);
    const good = remember([], hex(1), 5, 'lab');
    const raw = JSON.stringify([null, { address: 'bogus', used: 1 }, { address: hex(2) }, ...good, ...good]);
    expect(parseRecent(raw)).toEqual(good);
  });
});
