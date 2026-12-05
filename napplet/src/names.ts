// Display names for pubkeys. Pure, so it can be unit-tested outside a runtime.
import { npubEncode } from 'nostr-tools/nip19';
import { HEX64 } from './address.js';

export const MAX_NAME = 40;

/** An abbreviated key for compact rows. */
export const shortKey = (key: string) => (key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key);

/** The full npub for tooltips, or the input when it is not a hex pubkey. */
export const npub = (key: string) => (HEX64.test(key) ? npubEncode(key.toLowerCase()) : key);

/** The best name in untrusted kind-0 metadata, collapsed to one short line, or ''. */
export function profileName(profile: Record<string, unknown> | null | undefined): string {
  if (!profile) return '';
  for (const field of ['displayName', 'display_name', 'name', 'nip05']) {
    const value = profile[field];
    if (typeof value !== 'string') continue;
    const name = value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
    if (name) return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name;
  }
  return '';
}
