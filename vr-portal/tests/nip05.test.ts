// How a NIP-05 address becomes a bunker:// link.
import { expect, test } from 'bun:test';
import { bunkerFromNostrJson, FALLBACK_BUNKER_RELAYS, parseNip05 } from '../src/nip05.ts';

const key = 'ab'.repeat(32);
const relays = (uri: string) => new URL(uri).searchParams.getAll('relay');

test('parses name@domain and bare domains, and refuses links', () => {
  expect(parseNip05(' Bob@Example.com ')).toEqual({ name: 'bob', domain: 'example.com' });
  expect(parseNip05('example.com')).toEqual({ name: '_', domain: 'example.com' });
  expect(parseNip05('bunker://abc')).toBeNull();
  expect(parseNip05('nsec1qqqq')).toBeNull();
  expect(parseNip05('bob@')).toBeNull();
});

test('takes relays from nip46 by pubkey or nip46.relays, else guesses', () => {
  const names = { bob: key.toUpperCase() };
  const byKey = bunkerFromNostrJson('bob', { names, nip46: { [key.toUpperCase()]: ['wss://a.example'] } });
  expect(byKey.pubkey).toBe(key);
  expect(byKey.uri.startsWith(`bunker://${key}?`)).toBe(true);
  expect(relays(byKey.uri)).toEqual(['wss://a.example']);
  expect(relays(bunkerFromNostrJson('bob', { names, nip46: { relays: ['wss://b.example', 'https://x'] } }).uri)).toEqual(['wss://b.example']);
  const withRelays = bunkerFromNostrJson('bob', { names, relays: { [key]: ['wss://c.example', 'wss://relay.nsec.app'] } });
  expect(withRelays.guessed).toBe(true);
  expect(relays(withRelays.uri)).toEqual([...FALLBACK_BUNKER_RELAYS, 'wss://c.example']);
  const guess = bunkerFromNostrJson('bob', { names });
  expect(guess.guessed).toBe(true);
  expect(relays(guess.uri)).toEqual(FALLBACK_BUNKER_RELAYS);
});

test('refuses a document without a valid key for the name', () => {
  expect(() => bunkerFromNostrJson('bob', { names: { alice: key } })).toThrow('no key for "bob"');
  expect(() => bunkerFromNostrJson('bob', { names: { bob: 'npub1xyz' } })).toThrow('no key');
  expect(() => bunkerFromNostrJson('bob', null)).toThrow('no key');
});
