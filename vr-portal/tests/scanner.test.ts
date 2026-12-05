// What the bunker QR scanner accepts and how it explains anything else.
import { expect, test } from 'bun:test';
import { parseBunkerScan } from '../src/scanner.ts';

const key = 'a'.repeat(64);

test('accepts a bunker link and strips a nostr: prefix and whitespace', () => {
  const uri = `bunker://${key}?relay=wss%3A%2F%2Frelay.nsec.app&secret=abc`;
  expect(parseBunkerScan(uri)).toBe(uri);
  expect(parseBunkerScan(`  nostr:${uri}\n`)).toBe(uri);
  expect(parseBunkerScan(`bunker://${key}?relay=wss://a.example&relay=wss://b.example`)).toContain('relay=wss://b.example');
});

test('refuses other codes with a reason', () => {
  expect(() => parseBunkerScan(`nostrconnect://${key}?relay=wss://r.example`)).toThrow('nostrconnect');
  expect(() => parseBunkerScan('nsec1qqqqqqqq')).toThrow('private key');
  expect(() => parseBunkerScan('https://example.com')).toThrow('not a bunker');
  expect(() => parseBunkerScan('bunker://nothex?relay=wss://r.example')).toThrow('signer key');
  expect(() => parseBunkerScan(`bunker://${key}`)).toThrow('relay');
  expect(() => parseBunkerScan(`bunker://${key}?relay=https://r.example`)).toThrow('relay');
});
