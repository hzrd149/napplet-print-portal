// Server identity: the Nostr secret key in server/.data/server.key (created on
// first run), the relays it listens on, and the nprofile clients connect with.
// `bun src/keys.ts` prints that nprofile (used by dev.mjs).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bytesToHex, hexToBytes } from 'nostr-tools/utils';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { decode, nprofileEncode } from 'nostr-tools/nip19';

export const DEFAULT_RELAYS = ['wss://relay.contextvm.org', 'wss://bucket.coracle.social'];

/** Relays from `RELAY` (comma-separated), else the public defaults. */
export const RELAYS = (process.env.RELAY ?? '').split(',').map((url) => url.trim()).filter(Boolean);
if (RELAYS.length === 0) RELAYS.push(...DEFAULT_RELAYS);

export const DATA_DIR = process.env.DATA_DIR ?? join(import.meta.dir, '..', '.data');

function readIdentity(path: string) {
  const value = readFileSync(path, 'utf8').trim();
  try {
    let secret: string;
    if (/^[0-9a-fA-F]{64}$/.test(value)) {
      secret = value.toLowerCase();
    } else {
      const decoded = decode(value);
      if (decoded.type !== 'nsec') throw new Error('Not a secret key');
      secret = bytesToHex(decoded.data);
    }
    return { secret, pubkey: getPublicKey(hexToBytes(secret)) };
  } catch {
    // Do not include parser errors: they may contain secret input.
    throw new Error(`Invalid server key in ${path}: expected an nsec or 64-character hex secret`);
  }
}

export function loadServerKey(
  path = join(DATA_DIR, 'server.key'),
  nsecFile = process.env.PRINT_NSEC_FILE,
) {
  // Operator-supplied credentials are read-only and take precedence over the
  // generated identity. Never chmod, copy, or replace a systemd credential.
  if (nsecFile) return readIdentity(nsecFile);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, bytesToHex(generateSecretKey()) + '\n', { mode: 0o600, flag: 'wx' });
  }
  chmodSync(path, 0o600);
  return readIdentity(path);
}

/** The single copyable server address: an nprofile with the CVM relays. */
export const serverAddress = (pubkey: string, relays = RELAYS) => nprofileEncode({ pubkey, relays });

if (import.meta.main) console.log(serverAddress(loadServerKey().pubkey));
