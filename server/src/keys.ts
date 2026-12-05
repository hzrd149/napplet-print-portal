// Server identity: the Nostr secret key from --cvm-key, --key-file, PRINT_NSEC,
// PRINT_NSEC_FILE or else server/.data/server.key (created on first run), the relays it listens on, and the nprofile clients connect with.
// `bun src/keys.ts` prints that nprofile (used by dev.mjs).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bytesToHex, hexToBytes } from 'nostr-tools/utils';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { decode, nprofileEncode } from 'nostr-tools/nip19';

export const DEFAULT_RELAYS = ['wss://relay.contextvm.org', 'wss://bucket.coracle.social'];

export function resolveRelays(option?: string) {
  // RELAY is the name v0.1.0 read; empty values (from compose) count as unset.
  const urls = (option ?? (process.env.RELAYS || process.env.RELAY) ?? '').split(',').map((url) => url.trim()).filter(Boolean);
  if (!urls.length && option === undefined) return DEFAULT_RELAYS;
  if (!urls.length || urls.some(url => !URL.canParse(url) || !/^wss?:\/\//i.test(url)))
    throw Error('Expected a comma-separated list of ws:// or wss:// relay URLs.');
  return [...new Set(urls)];
}

export const DATA_DIR = process.env.DATA_DIR ?? join(import.meta.dir, '..', '.data');

function parseIdentity(value: string, source: string) {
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
    throw new Error(`Invalid server key in ${source}: expected an nsec or 64-character hex secret`);
  }
}

export function loadServerKey(options: { cvmKey?: string; keyFile?: string } = {}) {
  if (options.cvmKey !== undefined && options.keyFile !== undefined)
    throw Error('Choose either --cvm-key or --key-file.');
  if (options.cvmKey !== undefined) return parseIdentity(options.cvmKey.trim(), '--cvm-key');
  // Empty values count as unset, so compose files can pass `${PRINT_NSEC:-}` through.
  const envKey = process.env.PRINT_NSEC?.trim() || undefined;
  const envFile = process.env.PRINT_NSEC_FILE || undefined;
  if (options.keyFile === undefined && envKey !== undefined) {
    if (envFile !== undefined) throw Error('Set either PRINT_NSEC or PRINT_NSEC_FILE, not both.');
    return parseIdentity(envKey, 'PRINT_NSEC');
  }
  const nsecFile = options.keyFile ?? envFile;
  // Operator-supplied credentials are read-only and take precedence over the
  // generated identity. Never chmod, copy, or replace a systemd credential.
  if (nsecFile !== undefined) return parseIdentity(readFileSync(nsecFile, 'utf8').trim(), nsecFile);
  const path = join(DATA_DIR, 'server.key');
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, bytesToHex(generateSecretKey()) + '\n', { mode: 0o600, flag: 'wx' });
  }
  chmodSync(path, 0o600);
  return parseIdentity(readFileSync(path, 'utf8').trim(), path);
}

/** The single copyable server address: an nprofile with the CVM relays. */
export const serverAddress = (pubkey: string, relays = resolveRelays()) => nprofileEncode({ pubkey, relays });

if (import.meta.main) console.log(serverAddress(loadServerKey().pubkey));
