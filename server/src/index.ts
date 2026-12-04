import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { NostrServerTransport } from '@contextvm/sdk/transport';
import { PrivateKeySigner } from '@contextvm/sdk/signer';
import { ApplesauceRelayPool } from '@contextvm/sdk/relay';
import { EncryptionMode } from '@contextvm/sdk/core';
import { parsePubkey } from '../../src/address.ts';
import { DATA_DIR, RELAYS, loadServerKey, serverAddress } from './keys.ts';
import { Portal } from './portal.ts';
import { cups } from './cups.ts';
import { makeServer } from './cvm.ts';

export async function serve(printers: string, owner?: string) {
  const queues = printers.split(',').map((q) => q.trim()).filter(Boolean);
  if (!queues.length) throw Error('Set --printers or PRINTERS. Run `bun run print-server printers` to list local queues.');
  if (queues.some((q) => !/^[\w.-]+$/.test(q))) throw Error('Invalid queue name in --printers or PRINTERS');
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
  const { secret, pubkey } = loadServerKey();
  const server = makeServer(portal, pubkey);
  const pool = new ApplesauceRelayPool(RELAYS);
  await server.connect(
    new NostrServerTransport({
      signer: new PrivateKeySigner(secret),
      relayHandler: pool,
      encryptionMode: EncryptionMode.REQUIRED,
      injectClientPubkey: true,
      isAnnouncedServer: false,
      publishRelayList: false,
      relayListUrls: RELAYS,
      bootstrapRelayUrls: [],
      maxSessions: 256,
    }),
  );
  console.log('Print server:', serverAddress(pubkey));
  const cleanup = setInterval(() => portal.expire(), 60_000);
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(cleanup);
    await server.close();
    await pool.disconnect();
    db.close();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (import.meta.main) {
  process.umask(0o077);
  await serve(process.env.PRINTERS ?? '', process.env.OWNER ?? process.env.FIRST_ADMIN);
}
