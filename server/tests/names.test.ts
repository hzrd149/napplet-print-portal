import { expect, test } from 'bun:test';
import { MAX_NAME, npub, profileName, shortKey } from '../../src/names.ts';

test('profileName picks the first usable field and sanitizes it', () => {
  expect(profileName(null)).toBe('');
  expect(profileName({ displayName: '  ', name: 'alice' })).toBe('alice');
  expect(profileName({ display_name: 'Al‮ice\n\tB', name: 'x' })).toBe('Al ice B');
  expect(profileName({ name: 7, nip05: 'bob@example.com' })).toBe('bob@example.com');
  const long = profileName({ name: 'x'.repeat(100) });
  expect(long.length).toBe(MAX_NAME);
  expect(long.endsWith('…')).toBe(true);
});

test('key helpers', () => {
  const hex = 'a'.repeat(64);
  expect(npub(hex).startsWith('npub1')).toBe(true);
  expect(npub('nope')).toBe('nope');
  expect(shortKey(hex)).toBe('aaaaaaaa…aaaaaa');
});
