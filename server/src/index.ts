import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { NostrServerTransport } from '@contextvm/sdk/transport';
import { PrivateKeySigner } from '@contextvm/sdk/signer';
import { ApplesauceRelayPool } from '@contextvm/sdk/relay';
import { EncryptionMode } from '@contextvm/sdk/core';
import { parsePubkey } from '../../src/address.ts';
import { DATA_DIR, resolveRelays, loadServerKey, serverAddress } from './keys.ts';
import { Portal } from './portal.ts';
import { cups } from './cups.ts';
import { makeServer } from './cvm.ts';

export async function serve(printers: string, owner?: string, options: { cvmKey?: string; keyFile?: string; relays?: string } = {}) {
  const queues = printers.split(',').map((q) => q.trim()).filter(Boolean);
  if (!queues.length) throw Error('Set --printers or PRINTERS. Run `bun run print-server printers` to list local queues.');
  if (queues.some((q) => !/^[\w.-]+$/.test(q))) throw Error('Invalid queue name in --printers or PRINTERS');
  const relays = resolveRelays(options.relays);
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const db = new Database(join(DATA_DIR, 'portal.sqlite'));
  const portal = new Portal(db, queues, cups);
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
  const { secret, pubkey } = loadServerKey(options);
  const server = makeServer(portal, pubkey);
  const pool = new ApplesauceRelayPool(relays);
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
    // Allow time for a CUPS lookup and cancel (up to 10s per request).
    const deadline = setTimeout(() => {
      console.error('Print server shutdown timed out');
      process.exit(1);
    }, 30_000);
    try {
      await server.drain();
      await server.close(); // The Nostr transport disconnects its relay pool.
    } catch (error) {
      await pool.disconnect();
      throw error;
    } finally {
      clearTimeout(deadline);
      db.close();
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
