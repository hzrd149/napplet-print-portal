import { describe, expect, test } from 'bun:test';
import { serverAddress } from '../../src/address.ts';
import { decode } from 'nostr-tools/nip19';
import { intentServer, NAPPLET_NADDR, PAJA_URL, pajaIntentLink, PRINT_OPEN, printOpenUri } from '../../src/intent.ts';

const pubkey = 'ab'.repeat(32);
const nprofile = serverAddress({ pubkey, relays: ['wss://relay.example.com'] });
const naddr = 'naddr1qqxnzdesxqmnxvpexqunzvpcqyt8wumn8ghj7un9d3shjtnwdaehgu3wvfskueqzyp3t5lg9';

describe('napplet:print/open', () => {
  test('accepts an nprofile, hex pubkey or nostr: URI and rejects anything else', () => {
    expect(intentServer({ server: nprofile })).toBe(nprofile);
    expect(intentServer({ server: ` nostr:${nprofile} ` })).toBe(nprofile);
    expect(intentServer({ server: pubkey })).toBe(pubkey);
    for (const payload of [undefined, null, 'x', [nprofile], {}, { server: 1 }, { server: 'npub1xyz' }, { server: 'x'.repeat(3000) }]) {
      expect(intentServer(payload)).toBeUndefined();
    }
  });

  test('builds a Paja link with a completely percent-encoded intent URI', () => {
    const link = new URL(pajaIntentLink(nprofile, naddr));
    expect(link.origin + link.pathname).toBe(PAJA_URL);
    expect(link.hash).toBe('');
    const raw = link.search.slice(1).split('&');
    expect(raw[0]).toMatch(/^intent=[^:/?#&=]+$/);
    expect(link.searchParams.get('intent')).toBe(`${PRINT_OPEN}?server=${nprofile}`);
    expect(link.searchParams.get('naddr')).toBe(naddr);
  });

  test('carries the server as a text query parameter, never JSON', () => {
    for (const link of [pajaIntentLink(nprofile, naddr), pajaIntentLink(pubkey)]) {
      const url = new URL(link);
      expect(url.searchParams.has('payload')).toBe(false);
      const decoded = decodeURIComponent(decodeURIComponent(url.search));
      expect(decoded).not.toMatch(/[{}\[\]"]/);
      expect(() => JSON.parse(url.searchParams.get('intent')!)).toThrow();
    }
  });

  test('names the published napplet', () => {
    const pointer = decode(NAPPLET_NADDR);
    expect(pointer.type).toBe('naddr');
    expect(pointer.data).toMatchObject({ kind: 35129, identifier: 'napplet-print-portal' });
    expect(new URL(pajaIntentLink(pubkey, NAPPLET_NADDR)).searchParams.get('naddr')).toBe(NAPPLET_NADDR);
  });

  test('builds the queried convention URI', () => {
    expect(printOpenUri(` nostr:${nprofile}`)).toBe(`${PRINT_OPEN}?server=${nprofile}`);
    expect(() => printOpenUri('nope')).toThrow();
  });

  test('omits the pointer when none is given and refuses bad input', () => {
    const link = new URL(pajaIntentLink(pubkey, undefined, 'http://127.0.0.1:5197/?x=1#y'));
    expect([...link.searchParams.keys()]).toEqual(['intent']);
    expect(link.hash).toBe('');
    expect(() => pajaIntentLink('nope')).toThrow();
    expect(() => pajaIntentLink(pubkey, 'npub1abc')).toThrow();
  });
});
