// Recently used print servers, kept in NAP-STORAGE by `api.ts`. Pure, so it
// can be unit-tested outside a runtime.
import { parseServerAddress, serverAddress } from './address.js';

/** A print server the user signed in to, with the last queue they printed on. */
export interface RecentServer {
  address: string;
  pubkey: string;
  printer?: string;
  used: number;
}

export const MAX_RECENT = 5;

function normalize(address: string) {
  const server = parseServerAddress(address);
  return { address: serverAddress(server), pubkey: server.pubkey };
}

/** Decode a stored list, dropping anything malformed. */
export function parseRecent(raw: string | null): RecentServer[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const list: RecentServer[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const { address, printer, used } = item as Record<string, unknown>;
    if (typeof address !== 'string' || typeof used !== 'number' || !Number.isFinite(used)) continue;
    try {
      const server = normalize(address);
      if (list.some((row) => row.pubkey === server.pubkey)) continue;
      list.push({ ...server, used, ...(typeof printer === 'string' && printer ? { printer } : {}) });
    } catch {
      // Skip addresses that no longer parse.
    }
    if (list.length === MAX_RECENT) break;
  }
  return list;
}

/** Move a server to the front, keeping its last printer unless a new one is given. */
export function remember(list: RecentServer[], address: string, now: number, printer?: string): RecentServer[] {
  const server = normalize(address);
  const previous = list.find((row) => row.pubkey === server.pubkey);
  const kept = printer || previous?.printer;
  const entry: RecentServer = { ...server, used: now, ...(kept ? { printer: kept } : {}) };
  return [entry, ...list.filter((row) => row.pubkey !== server.pubkey)].slice(0, MAX_RECENT);
}

export function forget(list: RecentServer[], pubkey: string): RecentServer[] {
  return list.filter((row) => row.pubkey !== pubkey);
}
