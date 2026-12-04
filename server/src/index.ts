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
import { cups, listQueues } from './cups.ts';
import { makeServer } from './cvm.ts';

process.umask(0o077);
const queues = (process.env.PRINTERS ?? '')
  .split(',')
  .map((q) => q.trim())
  .filter(Boolean);
if (!queues.length) {
  const found = listQueues();
  console.error('Set PRINTERS to a comma-separated list of local CUPS queue names.');
  if (!found) console.error('CUPS is not reachable; check `lpstat -p` and CUPS_SOCKET.');
  else if (!found.queues.length) console.error('CUPS has no queues configured yet.');
  else {
    console.error('Available queues:');
    for (const q of found.queues) console.error('  ' + q);
    console.error(`\nExample: PRINTERS=${found.queues[0]} pnpm dev:server`);
  }
  if (found && !found.bridge)
    console.error('Warning: python3-cups is not installed; printing will fail until it is.');
  process.exit(1);
}
if (queues.some((q) => !/^[\w.-]+$/.test(q))) throw Error('Invalid queue name in PRINTERS');
mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
const db = new Database(join(DATA_DIR, 'portal.sqlite'));
const portal = new Portal(db, queues, cups);
if (!db.query('SELECT 1 FROM users LIMIT 1').get())
  portal.bootstrap(parsePubkey(process.env.FIRST_ADMIN ?? ''));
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
