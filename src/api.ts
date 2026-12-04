import { cvm, fs, identity, outbox, storage } from '@napplet/sdk';
import { parseServerAddress } from './address.js';
import { runtimeHasDomain } from './domain-availability.js';
import { parseRecent, type RecentServer } from './recent.js';
import { FORMATS, formatOf, sniffFormat } from './formats.js';
import { CHUNK_BYTES, MAX_BYTES, PROOF_KIND, type Account } from './protocol.js';

export type LoginStep = 'contact' | 'sign' | 'verify';

export function client(address: string, user: string) {
  const server = parseServerAddress(address);
  let initialized = false;
  async function call<T>(name: string, args: Record<string, unknown> = {}) {
    if ((await identity.getPublicKey()) !== user) throw Error('Shell identity changed; reconnect');
    const result = await cvm.callTool(server, name, args, {
      initialize: !initialized,
      payment: 'deny',
      timeoutMs: 20000,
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
    const read = await fs.read(entry.path, { offset, length: Math.min(CHUNK_BYTES, size - offset) });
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

function checkSize(size: number | undefined) {
  if (!size || size > MAX_BYTES) throw Error('Choose a file up to 2 MiB');
  return size;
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
