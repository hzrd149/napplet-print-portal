// NAP-INTENT entry point: `napplet:print/open` with a `server` parameter opens
// the portal on that print server. Pure, so the server CLI can build links and
// tests can run outside a runtime.
import { parseServerAddress } from './address.js';

/** Archetype role this napplet fulfills. */
export const PRINT_ARCHETYPE = 'print';
/** Exact, queryless convention identity the napplet handles. */
export const PRINT_OPEN = 'napplet:print/open';
/** Advertised payload parameter names, in order. */
export const PRINT_OPEN_PARAMS = ['server'] as const;
/** The published napplet (kind 35129, d `napplet-print-portal`) that Paja links open. */
export const NAPPLET_NADDR =
  'naddr1qvzqqqyf8ypzqfngzhsvjggdlgeycm96x4emzjlwf8dyyzdfg4hefp89zpkdgz99qy28wumn8ghj7un9d3shjtnyv9kh2uewd9hszyrhwden5te0dehhxarj9emkjmn9qyvhwumn8ghj7urewfsk66ty9enxjct5dfskvtnrdaksz9thwden5te0wfjkccte9ejxjar5duh8qatzqq2xuctswpkx2apdwpexjmn594cx7un5v9kqz6n332';
/** The hosted Kehto Paja runtime. */
export const PAJA_URL = 'https://kehto.github.io/web/paja/';

/**
 * The server address carried by an untrusted `napplet:print/open` payload:
 * `{ server }` with an nprofile or 64-hex pubkey, optionally `nostr:`-prefixed.
 * Returns undefined unless it parses as a server address.
 */
export function intentServer(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
  const server = (payload as { server?: unknown }).server;
  if (typeof server !== 'string' || server.length > 2048) return;
  const value = server.trim().replace(/^nostr:/, '');
  try {
    parseServerAddress(value);
    return value;
  } catch {
    return;
  }
}

/** The queryless convention plus the server as its one text query parameter. */
export function printOpenUri(server: string): string {
  const address = intentServer({ server });
  if (!address) throw Error('Enter a server nprofile or a 64-character hex pubkey');
  return `${PRINT_OPEN}?server=${encodeURIComponent(address)}`;
}

/**
 * A Kehto Paja link that opens the napplet `naddr` (or `nevent`) with a
 * `napplet:print/open` intent for `server`. The server rides as a text query
 * parameter in the convention URI; the link never uses Paja's JSON `payload`
 * field. Without a pointer, Paja uses the recipient's installed handler for
 * the `print` archetype.
 */
export function pajaIntentLink(server: string, pointer?: string, base = PAJA_URL): string {
  const uri = printOpenUri(server);
  const url = new URL(base);
  url.search = '';
  url.hash = '';
  const pairs = [`intent=${encodeURIComponent(uri)}`];
  const target = pointer?.trim().replace(/^nostr:/, '');
  if (target) {
    if (!/^(naddr|nevent)1[02-9ac-hj-np-z]+$/.test(target)) throw Error('The napplet pointer must be an naddr or nevent');
    pairs.push(`${target.startsWith('naddr') ? 'naddr' : 'nevent'}=${encodeURIComponent(target)}`);
  }
  url.search = `?${pairs.join('&')}`;
  return url.href;
}
