import { createHash } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { verifyEvent, type NostrEvent } from 'nostr-tools/pure';
import { blossomUrl, parseBlossomUri, type BlobRef } from '../../napplet/src/blob.ts';
import { errorText } from './portal.ts';

/** Downloads a document's ciphertext; `Portal` takes one so tests can stay offline. */
export type Downloader = (blob: BlobRef, maxBytes: number) => Promise<{ bytes: Uint8Array<ArrayBuffer>; from: string }>;

/** Addresses a user must never make the server reach: loopback, private networks, link-local, multicast… */
const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3], // multicast and reserved, up to 255.255.255.255
] as const)
  blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64 can reach any IPv4 address
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(address: string) {
  const family = isIP(address);
  if (!family) return false;
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

type Lookup = typeof dnsLookup;

/** A DNS lookup that refuses non-public answers, so the check covers the address actually connected to. */
export function publicLookup(resolve: Lookup = dnsLookup): Lookup {
  return ((host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    resolve(host, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      const list = addresses as unknown as LookupAddress[];
      const bad = list.find((a) => !isPublicAddress(a.address));
      if (bad || !list.length)
        return callback(Object.assign(Error(`${host} resolves to a private address`), { code: 'EPRIVATE' }));
      if (options.all) callback(null, list);
      else callback(null, list[0].address, list[0].family);
    });
  }) as unknown as Lookup;
}

const MAX_CANDIDATES = 10;
const MAX_REDIRECTS = 3;
/** For the whole download, across every candidate. */
const TIMEOUT_MS = 120_000;

/** One GET with a byte cap; redirects are returned, not followed. */
function get(url: URL, maxBytes: number, lookup: Lookup, signal: AbortSignal) {
  return new Promise<{ status: number; location?: string; bytes?: Buffer }>((resolve, reject) => {
    const req = request(url, { method: 'GET', lookup, signal, headers: { Accept: '*/*' } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, location: res.headers.location });
      }
      if (status !== 200) {
        res.resume();
        return resolve({ status });
      }
      const declared = Number(res.headers['content-length']);
      if (declared > maxBytes) {
        req.destroy(Error('larger than the document'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(Error('larger than the document'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve({ status, bytes: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** Fetch `url`, following up to three https redirects, each through the public-address check. */
async function download(start: string, maxBytes: number, lookup: Lookup, signal: AbortSignal) {
  let url = new URL(start);
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'https:') throw Error('not https');
    if (url.username || url.password) throw Error('credentials in URL');
    const result = await get(url, maxBytes, lookup, signal);
    if (result.bytes) return result.bytes;
    if (!result.location || hop >= MAX_REDIRECTS) throw Error(`HTTP ${result.status}`);
    url = new URL(result.location, url);
  }
}

/** Where to look for the blob: given URLs first, then BUD-10 server hints, then the authors' BUD-03 lists. */
export async function candidates(blob: BlobRef, serverList: (author: string) => Promise<string[]>) {
  const urls: string[] = [];
  const later: (() => Promise<string[]>)[] = [];
  for (const uri of blob.urls) {
    if (uri.startsWith('https:')) urls.push(uri);
    const parsed = parseBlossomUri(uri);
    if (!parsed || parsed.sha256 !== blob.sha256) continue;
    urls.push(...parsed.servers.map((s) => blossomUrl(s, parsed.sha256, parsed.extension)));
    for (const author of parsed.authors)
      later.push(async () =>
        (await serverList(author).catch(() => [])).map((s) => blossomUrl(s, parsed.sha256, parsed.extension)),
      );
  }
  for (const next of later) {
    if (new Set(urls).size >= MAX_CANDIDATES) break;
    urls.push(...(await next()));
  }
  return [...new Set(urls)].slice(0, MAX_CANDIDATES);
}

/**
 * The real downloader: tries each candidate until one returns bytes whose SHA-256 is `blob.sha256`.
 * `serverList` resolves an author's BUD-03 servers; `resolve` is injectable for tests.
 */
export function makeDownloader(serverList: (author: string) => Promise<string[]>, resolve?: Lookup): Downloader {
  const lookup = publicLookup(resolve);
  return async (blob, maxBytes) => {
    const urls = await candidates(blob, serverList);
    if (!urls.length) throw Error('Could not download the document: no usable https or blossom: location');
    let last = '';
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    for (const url of urls) {
      if (signal.aborted) break;
      const host = new URL(url).host;
      try {
        const bytes = await download(url, maxBytes, lookup, signal);
        if (createHash('sha256').update(bytes).digest('hex') !== blob.sha256) throw Error('content does not match');
        return { bytes: new Uint8Array(bytes), from: host };
      } catch (error) {
        last = `${host}: ${errorText(error)}`;
        console.log(`Blob ${blob.sha256.slice(0, 12)}… not taken from ${last}`);
      }
    }
    throw Error(`Could not download the document (${signal.aborted ? 'took over 2 minutes' : last})`);
  };
}

/** A user's Blossom servers from their latest kind 10063 event (BUD-03), as https origins. */
export function relayServerList(
  subscribe: (filters: object[], onEvent: (event: NostrEvent) => void, onEose?: () => void) => Promise<() => void>,
) {
  return async (author: string) => {
    let latest: NostrEvent | undefined;
    const done = Promise.withResolvers<void>();
    const timer = setTimeout(done.resolve, 5_000);
    const close = await subscribe(
      [{ kinds: [10063], authors: [author], limit: 1 }],
      (event) => {
        if (event.kind !== 10063 || event.pubkey !== author || !verifyEvent(event)) return;
        if (!latest || event.created_at > latest.created_at) latest = event;
      },
      done.resolve,
    );
    await done.promise;
    clearTimeout(timer);
    close();
    return (latest?.tags ?? [])
      .filter((t) => t[0] === 'server' && t[1])
      .flatMap((t) => {
        try {
          const url = new URL(t[1]);
          return url.protocol === 'https:' ? [url.origin] : [];
        } catch {
          return [];
        }
      })
      .slice(0, 5);
  };
}
