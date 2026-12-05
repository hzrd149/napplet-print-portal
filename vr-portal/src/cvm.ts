// The print portal protocol over ContextVM, for the VR portal. The CVM
// transport signs with a throwaway session key; the user's own signer (an
// extension, a NIP-46 bunker or a local key) signs exactly one event per sign
// in: the kind-21316 login proof that binds that session to the user.
import { Client } from '@contextvm/mcp-sdk/client/index.js';
import type { Transport } from '@contextvm/mcp-sdk/shared/transport.js';
import { CHUNK_BYTES, MAX_BYTES, PROOF_KIND, type Account, type Job } from '../../napplet/src/protocol.js';
import type { ServerRef } from '../../napplet/src/address.js';
import type { BlobRef } from '../../napplet/src/blob.js';
import type { PrintCapabilities, PrintOptions } from '../../napplet/src/print-options.js';

export interface EventTemplate {
  kind: number;
  created_at: number;
  content: string;
  tags: string[][];
}

export interface SignedEvent extends EventTemplate {
  id: string;
  pubkey: string;
  sig: string;
}

/** The part of a Nostr signer the login needs. */
export interface ProofSigner {
  getPublicKey(): Promise<string>;
  signEvent(template: EventTemplate): Promise<SignedEvent>;
}

/** An MCP connection plus the session pubkey the server sees for it. */
export interface Link {
  client: Client;
  /** The CVM session pubkey (the key the transport signs with). */
  session: string;
  /** Extra `_meta` for every call; tests use it to stand in for the transport's injected client pubkey. */
  meta?: Record<string, unknown>;
  close(): Promise<void>;
}

export interface PrinterList {
  printers: string[];
  formats: Record<string, string[]>;
  options: Record<string, PrintCapabilities | null>;
  maxBlobBytes: number;
}

export type LoginStep = 'contact' | 'sign' | 'verify';

/** The upload a document still needs before `jobs_submit`. */
export type Upload = { kind: 'chunks'; bytes: Uint8Array } | { kind: 'blob'; blob: BlobRef };

export const SESSION_EXPIRED = 'Sign in again';

/** Connect to a print server over Nostr with a fresh session key. */
export async function connectNostr(server: ServerRef): Promise<Link> {
  const [{ NostrClientTransport }, { PrivateKeySigner }, { ApplesauceRelayPool }, { EncryptionMode }] =
    await Promise.all([
      import('@contextvm/sdk/transport'),
      import('@contextvm/sdk/signer'),
      import('@contextvm/sdk/relay'),
      import('@contextvm/sdk/core'),
    ]);
  const signer = new PrivateKeySigner();
  const relays = new ApplesauceRelayPool(server.relays ?? []);
  const transport = new NostrClientTransport({
    signer,
    relayHandler: relays,
    serverPubkey: server.pubkey,
    encryptionMode: EncryptionMode.REQUIRED,
    logLevel: 'error',
  });
  const client = new Client({ name: 'print-portal-vr', version: '0.2.0' });
  await client.connect(transport as Transport);
  return {
    client,
    session: await signer.getPublicKey(),
    close: () => client.close(),
  };
}

/** The print portal tools, with sign in, automatic re-login and the upload loop. */
export class PrintClient {
  account?: Account;
  private user?: string;

  constructor(
    readonly server: ServerRef,
    private readonly link: Link,
    private readonly signer: ProofSigner,
  ) {}

  async call<T>(name: string, args: Record<string, unknown> = {}, timeoutMs = 20_000, retry = true): Promise<T> {
    const result = await this.link.client.callTool(
      { name, arguments: args, ...(this.link.meta ? { _meta: this.link.meta } : {}) },
      undefined,
      { timeout: timeoutMs },
    );
    const text = (result.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === 'text')?.text;
    if (result.isError) {
      // Sessions live in the server's memory: an hour passes, or it restarts.
      if (retry && text === SESSION_EXPIRED && this.account) {
        await this.login();
        return this.call<T>(name, args, timeoutMs, false);
      }
      throw Error(text ?? 'Print server rejected the request');
    }
    return (result.structuredContent ?? JSON.parse(text ?? 'null')) as T;
  }

  /** Sign in; `onStep` hears each phase as it starts. */
  async login(onStep?: (step: LoginStep) => void): Promise<Account> {
    onStep?.('contact');
    const user = (this.user ??= await this.signer.getPublicKey());
    const c = await this.call<{ session: string; challenge: string; server: string }>('auth_challenge', {}, 30_000, false);
    if (c.server !== this.server.pubkey) throw Error('Unexpected server identity');
    if (c.session !== this.link.session) throw Error('The server reported another session');
    onStep?.('sign');
    const proof = await this.signer.signEvent({
      kind: PROOF_KIND,
      created_at: Math.floor(Date.now() / 1000),
      content: '',
      tags: [
        ['p', this.server.pubkey],
        ['session', c.session],
        ['challenge', c.challenge],
        ['alt', 'Print Portal login'],
      ],
    });
    if (proof.pubkey !== user) throw Error('The signer signed with a different key');
    onStep?.('verify');
    this.account = await this.call<Account>('login', { proof }, 20_000, false);
    return this.account;
  }

  async printers(): Promise<PrinterList> {
    const list = await this.call<{
      printers: string[];
      formats?: Record<string, string[]>;
      options?: Record<string, PrintCapabilities | null>;
      max_blob_bytes?: number;
    }>('printers_list');
    return {
      printers: list.printers,
      formats: list.formats ?? {},
      options: list.options ?? {},
      maxBlobBytes: list.max_blob_bytes ?? 0,
    };
  }

  /**
   * Stage a document on the server. Idempotent: chunks the server already
   * holds are skipped, so a retry after a dropped connection resumes.
   */
  async upload(doc: { id: string; digest: string; size: number }, upload: Upload, onProgress?: (share: number) => void) {
    if (upload.kind === 'blob') {
      await this.call('uploads_begin', { id: doc.id, digest: doc.digest, size: doc.size, blob: upload.blob });
      onProgress?.(1);
      return;
    }
    const { bytes } = upload;
    if (bytes.length > MAX_BYTES) throw Error('Documents over 2 MiB must go through a file host');
    const { positions } = await this.call<{ positions: number[] }>('uploads_begin', {
      id: doc.id,
      digest: doc.digest,
      size: bytes.length,
    });
    for (let pos = 0; pos < bytes.length; pos += CHUNK_BYTES) {
      onProgress?.(pos / bytes.length);
      if (positions.includes(pos)) continue;
      await this.call('uploads_put', { id: doc.id, pos, data: toBase64(bytes.subarray(pos, pos + CHUNK_BYTES)) });
    }
    onProgress?.(1);
  }

  /** Queue an uploaded document. A blob is downloaded by the server first, which may take it two minutes. */
  submit(id: string, printer: string, options: PrintOptions, large: boolean) {
    return this.call<Job>('jobs_submit', { id, printer, options }, large ? 200_000 : 20_000);
  }

  async jobs(offset = 0) {
    return (await this.call<{ jobs: Job[] }>('jobs_list', { offset })).jobs;
  }

  job(id: string) {
    return this.call<Job>('jobs_get', { id });
  }

  cancel(id: string) {
    return this.call<Job>('jobs_cancel', { id });
  }

  async logout() {
    try {
      await this.call('logout', {}, 5000, false);
    } finally {
      this.account = undefined;
      await this.link.close().catch(() => {});
    }
  }
}

export function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
