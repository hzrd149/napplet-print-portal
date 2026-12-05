import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import {
  decryptDocument,
  encryptDocument,
  formatBlossomUri,
  parseBlossomUri,
  type BlobRef,
} from '../../napplet/src/blob.ts';
import { candidates, isPublicAddress, makeDownloader, publicLookup } from '../src/blob.ts';
import { Portal, type Queue } from '../src/portal.ts';
import { NO_CAPABILITIES } from '../../napplet/src/print-options.ts';

const hash = 'ab'.repeat(32);
const author = 'cd'.repeat(32);

test('BUD-10 URIs parse and format', () => {
  const uri = `blossom:${hash}.pdf?xs=cdn.example.com&xs=https://blobs.example.org&as=${author}&sz=1234`;
  const parsed = parseBlossomUri(uri)!;
  expect(parsed).toEqual({
    sha256: hash,
    extension: 'pdf',
    servers: ['https://cdn.example.com', 'https://blobs.example.org'],
    authors: [author],
    size: 1234,
  });
  expect(parseBlossomUri(formatBlossomUri(parsed))).toEqual(parsed);
  expect(parseBlossomUri(`blossom:${hash}`)).toMatchObject({ extension: '', servers: [], authors: [] });
  // http hints and malformed authors are dropped; non-blossom URIs are not parsed.
  expect(parseBlossomUri(`blossom:${hash}?xs=http://plain.example&as=nope`)).toMatchObject({ servers: [], authors: [] });
  expect(parseBlossomUri('https://cdn.example.com/x')).toBeNull();
  expect(parseBlossomUri('blossom:1234')).toBeNull();
});

test('documents round-trip through AES-GCM and refuse the wrong key', async () => {
  const plain = new TextEncoder().encode('%PDF-1.4\nsecret');
  const sealed = await encryptDocument(plain);
  expect(sealed.ciphertext.length).toBe(plain.length + 16);
  expect(sealed.sha256).toBe(createHash('sha256').update(sealed.ciphertext).digest('hex'));
  expect(await decryptDocument(sealed.ciphertext, sealed.key, sealed.iv)).toEqual(plain);
  const other = await encryptDocument(plain);
  await expect(decryptDocument(sealed.ciphertext, other.key, sealed.iv)).rejects.toThrow('Could not decrypt');
});

test('only public addresses are reachable', async () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '64:ff9b::a00:1'])
    expect(isPublicAddress(a)).toBe(false);
  for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) expect(isPublicAddress(a)).toBe(true);
  const fake = (addresses: string[]) =>
    publicLookup(((_host: string, _options: unknown, callback: (e: null, a: LookupAddress[]) => void) =>
      callback(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))) as never);
  const resolve = (lookup: ReturnType<typeof fake>) =>
    new Promise((ok, fail) => (lookup as never as Function)('h.example', { all: true }, (e: Error | null, a: unknown) => (e ? fail(e) : ok(a))));
  expect(await resolve(fake(['8.8.8.8']))).toEqual([{ address: '8.8.8.8', family: 4 }]);
  // One private answer taints the host: no picking the public one and hoping.
  await expect(resolve(fake(['8.8.8.8', '127.0.0.1']))).rejects.toThrow('private address');
});

test('the downloader refuses private hosts and plain http', async () => {
  const blob: BlobRef = { urls: ['https://internal.example/x', 'http://plain.example/x'], sha256: hash, key: '0'.repeat(64), iv: '0'.repeat(24) };
  const local = ((_h: string, _o: unknown, cb: (e: null, a: LookupAddress[]) => void) =>
    cb(null, [{ address: '127.0.0.1', family: 4 }])) as never;
  await expect(makeDownloader(async () => [], local)(blob, 100)).rejects.toThrow('private address');
});

test('candidates: URLs first, then server hints, then the author server list', async () => {
  const blob: BlobRef = {
    urls: ['https://first.example/file', `blossom:${hash}.pdf?xs=hint.example&as=${author}`, `blossom:${'ef'.repeat(32)}?xs=wrong.example`],
    sha256: hash,
    key: '',
    iv: '',
  };
  const asked: string[] = [];
  expect(
    await candidates(blob, async (who) => {
      asked.push(who);
      return ['https://listed.example', 'https://hint.example'];
    }),
  ).toEqual([
    'https://first.example/file',
    `https://hint.example/${hash}.pdf`,
    `https://listed.example/${hash}.pdf`,
  ]);
  expect(asked).toEqual([author]);
});

test('large documents arrive as encrypted blobs within the server limit', async () => {
  const handed: Buffer[] = [];
  const queue: Queue = {
    submit: async (_p, _t, document) => (handed.push(document), handed.length),
    formats: async () => [],
    capabilities: async () => NO_CAPABILITIES,
    inspect: async () => ({ status: 'queued' }),
    finished: async () => new Map(),
  };
  const hosted = new Map<string, Uint8Array<ArrayBuffer>>();
  const portal = new Portal(new Database(':memory:'), ['office'], queue, {
    maxBytes: 4 * 1048576,
    download: async (blob) => {
      const bytes = hosted.get(blob.sha256);
      if (!bytes) throw Error('Could not download the document (cdn.example: HTTP 404)');
      return { bytes, from: 'cdn.example' };
    },
  });
  const owner = getPublicKey(generateSecretKey());
  portal.setOwner(owner);
  portal.grant(owner, 'office', owner, true);
  expect(portal.maxBlobBytes).toBe(4 * 1048576);

  const plain = new Uint8Array(3 * 1048576);
  plain.set(new TextEncoder().encode('%PDF-1.7\n'));
  const digest = createHash('sha256').update(plain).digest('hex');
  const sealed = await encryptDocument(plain);
  const blob: BlobRef = { urls: [`blossom:${sealed.sha256}?xs=cdn.example`], sha256: sealed.sha256, key: sealed.key, iv: sealed.iv };

  // Over 2 MiB needs a blob; a blob may not exceed the operator's limit.
  expect(() => portal.begin(owner, crypto.randomUUID(), plain.length, digest)).toThrow('up to 2.0 MiB');
  expect(() => portal.begin(owner, crypto.randomUUID(), 5 * 1048576, digest, blob)).toThrow('up to 4.0 MiB');

  // Not hosted yet: a refusal, and no job row.
  const missing = crypto.randomUUID();
  expect(portal.begin(owner, missing, plain.length, digest, blob)).toEqual({ positions: [] });
  expect(() => portal.put(owner, missing, 0, 'AA==')).toThrow('not sent in chunks');
  await expect(portal.submit(owner, missing, 'office')).rejects.toThrow('HTTP 404');
  expect(portal.job(missing)).toBeNull();

  // The wrong key fails to decrypt, before any job exists.
  const wrong = crypto.randomUUID();
  hosted.set(sealed.sha256, sealed.ciphertext);
  portal.begin(owner, wrong, plain.length, digest, { ...blob, key: (await encryptDocument(plain)).key });
  await expect(portal.submit(owner, wrong, 'office')).rejects.toThrow('Could not decrypt');
  expect(portal.job(wrong)).toBeNull();

  // Same id, different blob: a conflict, not a silent swap.
  const id = crypto.randomUUID();
  portal.begin(owner, id, plain.length, digest, blob);
  expect(() => portal.begin(owner, id, plain.length, digest, { ...blob, iv: '1'.repeat(24) })).toThrow('Upload conflict');
  expect((await portal.submit(owner, id, 'office')).status).toBe('accepted');
  expect(handed[0].equals(Buffer.from(plain))).toBe(true);

  // A server with downloads off refuses blobs outright.
  const off = new Portal(new Database(':memory:'), ['office'], queue);
  off.setOwner(owner);
  off.grant(owner, 'office', owner, true);
  expect(off.maxBlobBytes).toBe(0);
  expect(() => off.begin(owner, crypto.randomUUID(), plain.length, digest, blob)).toThrow('does not download');
});
