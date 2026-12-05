import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { NostrServerTransport } from '@contextvm/sdk/transport';
import { PrivateKeySigner } from '@contextvm/sdk/signer';
import { ApplesauceRelayPool } from '@contextvm/sdk/relay';
import { EncryptionMode } from '@contextvm/sdk/core';
import { parsePubkey } from '../../src/address.ts';
import { DATA_DIR, resolveRelays, loadServerKey, serverAddress } from './keys.ts';
import { Portal, who, type BlobPolicy } from './portal.ts';
import { makeDownloader, relayServerList } from './blob.ts';
import { cups, listQueues } from './cups.ts';
import { makeServer } from './cvm.ts';

export async function serve(printers: string, owner?: string, options: { cvmKey?: string; keyFile?: string; relays?: string; maxBlobMib?: number } = {}) {
  const queues = printers.split(',').map((q) => q.trim()).filter(Boolean);
  if (!queues.length) throw Error('Set --printers or PRINTERS. Run `bun run cli printers` to list local queues.');
  if (queues.some((q) => !/^[\w.-]+$/.test(q))) throw Error('Invalid queue name in --printers or PRINTERS');
  const relays = resolveRelays(options.relays);
  const maxBlobMib = options.maxBlobMib ?? Number(process.env.MAX_BLOB_MIB ?? 50);
  if (!Number.isFinite(maxBlobMib) || maxBlobMib < 0 || maxBlobMib > 1024)
    throw Error('Set --max-blob-mib or MAX_BLOB_MIB to a number of MiB from 0 to 1024');
  const pool = new ApplesauceRelayPool(relays);
  const blobs: BlobPolicy | null = maxBlobMib
    ? {
        maxBytes: Math.floor(maxBlobMib * 1048576),
        download: makeDownloader(relayServerList((filters, onEvent, onEose) => pool.subscribe(filters as never, onEvent, onEose))),
      }
    : null;
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const db = new Database(join(DATA_DIR, 'portal.sqlite'));
  const portal = new Portal(db, queues, cups, blobs);
  if (!db.query('SELECT 1 FROM server_owner').get()) {
    if (!owner) throw Error('Set the server owner once: pass a public key after `serve` or set OWNER.');
    let pubkey: string;
    try {
      pubkey = parsePubkey(owner);
    } catch {
      throw Error('Invalid owner: expected an npub, nprofile or 64-character hex public key.');
    }
    portal.bootstrap(pubkey);
  }
  const ownerKey = db.query<{ pubkey: string }, []>('SELECT pubkey FROM server_owner').get()!.pubkey;
  console.log(`Starting: printers ${queues.join(', ')}; owner ${who(ownerKey)}; data ${DATA_DIR}; relays ${relays.join(', ')}; ${blobs ? `downloads up to ${maxBlobMib} MiB` : 'downloads off'}`);
  const known = await listQueues();
  if (!known) console.log(`CUPS is not reachable at ${process.env.CUPS_SOCKET ?? '/run/cups/cups.sock'}; jobs will fail until it is`);
  else
    for (const q of queues)
      if (!known.includes(q)) console.log(`CUPS has no queue named ${q} (it has: ${known.join(', ') || 'none'})`);
  const { secret, pubkey } = loadServerKey(options);
  const server = makeServer(portal, pubkey);
  const transport = new NostrServerTransport({
    signer: new PrivateKeySigner(secret),
    relayHandler: pool,
    encryptionMode: EncryptionMode.REQUIRED,
    injectClientPubkey: true,
    // Invite-only: no discovery events, profile metadata, or published relay list.
    isAnnouncedServer: false,
    publishRelayList: false,
    bootstrapRelayUrls: [],
    maxSessions: 256,
  });
  const stop = Promise.withResolvers<void>();
  const onSignal = () => stop.resolve();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  let cleanup: ReturnType<typeof setInterval> | undefined;
  try {
    const ready = server.connect(transport).then(() => true);
    if (await Promise.race([ready, stop.promise])) {
      console.log('Print server:', serverAddress(pubkey, relays));
      cleanup = setInterval(() => portal.expire(), 60_000);
      await stop.promise;
    }
  } finally {
    clearInterval(cleanup);
    console.log('Stopping…');
    // Allow a blob download (up to 2 min) and its CUPS handoff to finish.
    const deadline = setTimeout(() => {
      console.error('Print server shutdown timed out');
      process.exit(1);
    }, 240_000);
    try {
      await server.drain();
      await server.close(); // The Nostr transport disconnects its relay pool.
    } catch (error) {
      await pool.disconnect();
      throw error;
    } finally {
      clearTimeout(deadline);
      db.close();
      console.log('Stopped');
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  }
}

if (import.meta.main) {
  process.umask(0o077);
  await serve(process.env.PRINTERS ?? '', process.env.OWNER ?? process.env.FIRST_ADMIN);
  process.exit(0);
}
