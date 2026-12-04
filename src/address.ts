// Server addresses: an nprofile (pubkey + relays) or a bare hex pubkey. Pure,
// so it can be unit-tested outside a runtime.
import { decode as decodeNip19, nprofileEncode } from 'nostr-tools/nip19';

/** A ContextVM server: its pubkey and the relays it listens on. */
export interface ServerRef {
  pubkey: string;
  relays?: string[];
}

export const HEX64 = /^[0-9a-f]{64}$/i;

/** ContextVM relays used when an address names no relays. */
export const DEFAULT_RELAYS = ['wss://relay.contextvm.org', 'wss://bucket.coracle.social'];

/** Decode a server address (nprofile, or a 64-hex pubkey) into a CVM server ref. */
export function parseServerAddress(input: string): ServerRef {
  const value = input.trim();
  if (HEX64.test(value)) return { pubkey: value.toLowerCase(), relays: DEFAULT_RELAYS };
  if (value.startsWith('nprofile1')) {
    try {
      const decoded = decodeNip19(value);
      if (decoded.type === 'nprofile') {
        const relays = decoded.data.relays?.length ? decoded.data.relays : DEFAULT_RELAYS;
        return { pubkey: decoded.data.pubkey, relays };
      }
    } catch {
      // Fall through to the error below.
    }
  }
  throw new Error('Enter a server nprofile or a 64-character hex pubkey');
}

/** The copyable form of a server ref: an nprofile with its relays. */
export function serverAddress(server: ServerRef): string {
  return nprofileEncode({ pubkey: server.pubkey, relays: server.relays ?? DEFAULT_RELAYS });
}


/** A user pubkey from an npub, nprofile, `nostr:` URI or 64-hex string. */
export function parsePubkey(input: string): string {
  const value = input.trim().replace(/^nostr:/, '');
  if (HEX64.test(value)) return value.toLowerCase();
  try {
    const decoded = decodeNip19(value);
    if (decoded.type === 'npub') return decoded.data;
    if (decoded.type === 'nprofile') return decoded.data.pubkey;
  } catch {
    // Fall through to the error below.
  }
  throw new Error('Enter an npub, nprofile or 64-character hex pubkey');
}
