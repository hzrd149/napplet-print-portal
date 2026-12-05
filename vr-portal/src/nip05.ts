// Turn a NIP-05 address (name@domain) into a bunker:// link, so a user can
// type a short address on a headset instead of a long bunker URL. NIP-46 has
// dropped NIP-05 login, but domains still publish what it needs: the user's key
// under "names", and signer relays under "nip46" (keyed by pubkey in the old
// layout, or as { relays } in the current one). Without those, it asks on the
// usual signer relays and the user's NIP-05 "relays".

/** Relays to try when the domain names none: where Amber, nsec.app and this portal's own QR flow listen. */
export const FALLBACK_BUNKER_RELAYS = ['wss://relay.nsec.app', 'wss://bucket.coracle.social'];

/** `name@domain` or a bare `domain` (meaning `_@domain`), or null when `text` is neither. */
export function parseNip05(text: string): { name: string; domain: string } | null {
  const value = text.trim().toLowerCase();
  const match = /^(?:([a-z0-9._-]+)@)?((?:[a-z0-9-]+\.)+[a-z]{2,}|localhost)(?::\d+)?$/.exec(value);
  if (!match || value.includes('://')) return null;
  return { name: match[1] ?? '_', domain: value.slice(value.indexOf('@') + 1) };
}

const wsRelays = (list: unknown) =>
  Array.isArray(list) ? list.filter((r): r is string => typeof r === 'string' && /^wss?:\/\//i.test(r)) : [];

/** The bunker:// link a nostr.json document describes for `name`, and the user key it must sign as. */
export function bunkerFromNostrJson(name: string, json: unknown): { uri: string; pubkey: string; guessed: boolean } {
  const doc = (json ?? {}) as { names?: Record<string, unknown>; nip46?: unknown; relays?: Record<string, unknown> };
  const pubkey = doc.names?.[name];
  if (typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(pubkey)) throw Error(`That domain lists no key for "${name}"`);
  const key = pubkey.toLowerCase();
  const nip46 = (doc.nip46 ?? {}) as Record<string, unknown>;
  let relays = wsRelays(nip46[key] ?? nip46[pubkey]);
  if (!relays.length) relays = wsRelays(nip46.relays);
  // Without signer relays, the NIP-05 relays are only a guess at where the
  // signer listens, so also ask on the relays signer apps default to.
  const guessed = !relays.length;
  if (guessed) relays = [...new Set([...FALLBACK_BUNKER_RELAYS, ...wsRelays(doc.relays?.[key] ?? doc.relays?.[pubkey])])];
  const query = relays.map((r) => `relay=${encodeURIComponent(r)}`).join('&');
  return { uri: `bunker://${key}?${query}`, pubkey: key, guessed };
}

/** Look up `name@domain` over HTTPS and build its bunker:// link. */
export async function resolveNip05Bunker(address: { name: string; domain: string }, timeoutMs = 8000) {
  const url = `https://${address.domain}/.well-known/nostr.json?name=${encodeURIComponent(address.name)}`;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  } catch {
    throw Error(`Could not reach ${address.domain} to look up ${address.name}@${address.domain}`);
  }
  if (!res.ok) throw Error(`${address.domain} answered ${res.status} for ${address.name}@${address.domain}`);
  return bunkerFromNostrJson(address.name, await res.json().catch(() => null));
}
