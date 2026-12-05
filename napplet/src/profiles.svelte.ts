// Profile names of other users through optional NAP-COMMON. Lookups are lazy,
// deduplicated and cached for the session; without `common` every key falls
// back to its abbreviated form.
import { common } from '@napplet/sdk';
import { SvelteMap } from 'svelte/reactivity';
import { HEX64 } from './address.js';
import { runtimeHasDomain } from './domain-availability.js';
import { profileName, shortKey } from './names.js';

const names = new SvelteMap<string, string>();
const requested = new Set<string>();

async function load(pubkey: string) {
  try {
    const result = await common.getProfile(pubkey);
    names.set(pubkey, result.ok ? profileName(result.profile) : '');
  } catch {
    names.set(pubkey, '');
  }
}

/** The profile name of a hex pubkey once loaded, or '' (starting a lookup on first use). */
export function nameOf(pubkey: string): string {
  const key = pubkey.toLowerCase();
  if (!requested.has(key) && HEX64.test(key) && runtimeHasDomain('common')) {
    requested.add(key);
    // Defer so a template read never writes state during render.
    queueMicrotask(() => void load(key));
  }
  return names.get(key) ?? '';
}

/** A profile name, or the abbreviated key while unknown. */
export const label = (pubkey: string) => nameOf(pubkey) || shortKey(pubkey);
