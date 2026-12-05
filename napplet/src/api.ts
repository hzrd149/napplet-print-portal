import { cvm, fs, identity, outbox, storage, upload } from '@napplet/sdk';
import { parseServerAddress } from './address.js';
import { runtimeHasDomain } from './domain-availability.js';
import { parseRecent, type RecentServer } from './recent.js';
import { FORMATS, formatOf, sniffFormat } from './formats.js';
import { MAX_BYTES, PROOF_KIND, type Account } from './protocol.js';
import { encryptDocument, formatBlossomUri, type BlobRef } from './blob.js';

/** NAP-FS read size: large enough that a big document is not thousands of round trips. */
const READ_BYTES = 512 * 1024;

export type LoginStep = 'contact' | 'sign' | 'verify';

export function client(address: string, user: string) {
  const server = parseServerAddress(address);
  let initialized = false;
  async function call<T>(name: string, args: Record<string, unknown> = {}, timeoutMs = 20000) {
    if ((await identity.getPublicKey()) !== user) throw Error('Shell identity changed; reconnect');
    const result = await cvm.callTool(server, name, args, {
      initialize: !initialized,
      payment: 'deny',
      timeoutMs,
    });
    initialized = true;
    const text = result.content?.find((c) => c.type === 'text')?.text;
    if (result.isError) throw Error(text ?? 'Print server rejected the request');
    return (result.structuredContent ?? JSON.parse(text ?? 'null')) as T;
  }
  /** Sign in; `onStep` hears each phase (contact, sign, verify) as it starts. */
  async function login(onStep?: (step: LoginStep) => void) {
    onStep?.('contact');
    const c = await call<{ session: string; challenge: string; server: string }>('auth_challenge');
    if (c.server !== server.pubkey) throw Error('Unexpected server identity');
    onStep?.('sign');
    const signed = await outbox.publish(
      {
        kind: PROOF_KIND,
        created_at: Math.floor(Date.now() / 1000),
        content: '',
        tags: [
          ['p', server.pubkey],
          ['session', c.session],
          ['challenge', c.challenge],
          ['alt', 'Print Portal login'],
        ],
      },
      { toOutbox: false, relays: server.relays },
    );
    if (signed.event?.pubkey !== user) throw Error('Login needs a proof signed by the current account');
    onStep?.('verify');
    return call<Account>('login', { proof: signed.event });
  }
  return { call, login };
}

/** The shell's NAP-FS picker failed for a reason other than the user cancelling. */
export class FsPickerUnavailable extends Error {}

/**
 * The most the napplet reads into memory. Files over the print server's limit
 * but under this are still picked, so the Print tab can explain why they
 * cannot be printed; only this ceiling refuses at pick time.
 */
export const READ_LIMIT = 256 * 1024 * 1024;

/** Pick a document through the shell's NAP-FS file dialog. */
export async function pickDocument() {
  let entries;
  try {
    ({ entries } = await fs.pickFile({
      permissions: ['read'],
      accept: FORMATS.flatMap((f) => [{ mime: f.mime }, ...f.extensions.map((extension) => ({ extension }))]),
    }));
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (reason === 'cancelled') throw Error('No file selected');
    // e.g. `unsupported`: the shell injects fs but has no picker.
    throw new FsPickerUnavailable(reason);
  }
  const entry = entries[0];
  if (!entry) throw Error('No file selected');
  const size = checkSize((await fs.stat(entry.path)).size);
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (offset < size) {
    const read = await fs.read(entry.path, { offset, length: Math.min(READ_BYTES, size - offset) });
    const part = Uint8Array.from(atob(read.data), (c) => c.charCodeAt(0));
    if (!part.length || part.length !== read.bytesRead || read.offset !== offset)
      throw Error('Incomplete file read');
    bytes.set(part, offset);
    offset += part.length;
  }
  return picked(entry.name, bytes);
}

/** The `accept` attribute for the plain file input fallback. */
export const ACCEPT = FORMATS.flatMap((f) => [f.mime, ...f.extensions]).join(',');

/** Read a document from a plain `<input type="file">`, for shells without NAP-FS. */
export async function readDocumentFile(file: File) {
  checkSize(file.size);
  return picked(file.name, new Uint8Array(await file.arrayBuffer()));
}

export type PickedFile = Awaited<ReturnType<typeof picked>>;

export const mib = (bytes: number) => `${Math.floor((bytes / 1048576) * 10) / 10} MiB`;

function checkSize(size: number | undefined) {
  if (!size) throw Error('That file is empty');
  if (size > READ_LIMIT) throw Error(`This file is too large to open here; choose one up to ${mib(READ_LIMIT)}`);
  return size;
}

/** Why a file of `size` bytes cannot be printed on this server and shell, or '' when it can. */
export function sizeProblem(size: number, maxBlob: number, canUpload: boolean) {
  if (size <= MAX_BYTES) return '';
  if (maxBlob > MAX_BYTES && !canUpload)
    return `This file is ${mib(size)}. The print server takes files up to ${mib(maxBlob)}, but this shell cannot upload files over ${mib(MAX_BYTES)}.`;
  if (maxBlob < MAX_BYTES) return `This file is ${mib(size)}. This print server takes files up to ${mib(MAX_BYTES)}.`;
  if (size > maxBlob) return `This file is ${mib(size)}. This print server takes files up to ${mib(maxBlob)}.`;
  return '';
}

/**
 * Encrypt a document and hand the ciphertext to the shell's NAP-UPLOAD, for
 * documents too large to send over ContextVM. The file host sees only
 * ciphertext; the key goes to the print server over the encrypted CVM channel.
 */
export async function uploadBlob(bytes: Uint8Array<ArrayBuffer>, user: string, onProgress: (share: number) => void): Promise<BlobRef> {
  const sealed = await encryptDocument(bytes);
  let result = await upload.upload({ data: new Blob([sealed.ciphertext]), mimeType: 'application/octet-stream', noTransform: true });
  // Large uploads come back `pending`/`uploading`; follow them until they settle.
  while (result.ok && (result.status === 'pending' || result.status === 'uploading')) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const status = await upload.status(result.uploadId);
    if (status.bytesTotal) onProgress((status.bytesSent ?? 0) / status.bytesTotal);
    result = status;
  }
  if (!result.ok || result.status !== 'complete')
    throw Error(`The upload ${result.status === 'cancelled' ? 'was cancelled' : `failed${result.error ? `: ${result.error}` : ''}`}`);
  if (result.sha256 && result.sha256 !== sealed.sha256) throw Error('The file host changed the upload, so it cannot be printed');
  const https = [result.url, ...(result.fallbackUrls ?? [])].filter((u): u is string => !!u?.startsWith('https://'));
  const urls = [...new Set(https)].slice(0, 4);
  // A BUD-10 URI also lets the server find the blob on the user's other Blossom servers.
  if (result.rail === 'blossom')
    urls.push(formatBlossomUri({ sha256: sealed.sha256, extension: '', servers: https.map((u) => new URL(u).origin), authors: [user], size: sealed.ciphertext.length }));
  if (!urls.length) throw Error('The file host returned no https link for the upload');
  return { urls, sha256: sealed.sha256, key: sealed.key, iv: sealed.iv };
}

/** Hash a picked file and identify its format from its bytes, not its name. */
async function picked(name: string, bytes: Uint8Array<ArrayBuffer>) {
  const format = formatOf(sniffFormat(bytes) ?? '');
  if (!format) throw Error('Unsupported file: choose a PDF, image, PostScript or plain text file');
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
  return { id: crypto.randomUUID(), name, bytes, digest, format };
}

// Recent servers live in optional NAP-STORAGE, one list per shell user. Storage
// failures are ignored: remembering servers must never block printing.
const recentKey = (user: string) => `recent-servers:${user}`;

export async function loadRecent(user: string): Promise<RecentServer[]> {
  if (!runtimeHasDomain('storage')) return [];
  try {
    return parseRecent(await storage.getItem(recentKey(user)));
  } catch {
    return [];
  }
}

export async function saveRecent(user: string, list: RecentServer[]) {
  if (!runtimeHasDomain('storage')) return;
  try {
    await storage.setItem(recentKey(user), JSON.stringify(list));
  } catch {
    // Not fatal.
  }
}
