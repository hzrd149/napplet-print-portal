// Nostr plumbing for the VR portal, all through applesauce: one relay pool and
// event store, an account manager persisted to localStorage, and lazy lookups
// of the user's profile (kind 0) and Blossom server list (kind 10063).
import { AccountManager } from 'applesauce-accounts';
import {
  ExtensionAccount,
  NostrConnectAccount,
  PrivateKeyAccount,
  registerCommonAccountTypes,
} from 'applesauce-accounts/accounts';
import { castUser } from 'applesauce-common/casts';
import { EventStore } from 'applesauce-core';
import { getDisplayName, getProfilePicture } from 'applesauce-core/helpers';
import { createEventLoaderForStore } from 'applesauce-loaders/loaders';
import { RelayPool } from 'applesauce-relay';
import { NostrConnectSigner } from 'applesauce-signers';
import type { ProofSigner } from './cvm.js';
import { parseNip05, resolveNip05Bunker } from './nip05.js';

/** Relays that index profiles and server lists, used when the user's own are unknown. */
export const LOOKUP_RELAYS = ['wss://purplepag.es', 'wss://index.hzrd149.com', 'wss://relay.damus.io', 'wss://nos.lol'];
/** Where a NIP-46 signer and the VR portal meet for a nostrconnect:// login. */
export const SIGNER_RELAYS = ['wss://bucket.coracle.social'];
/** Used when the user has published no Blossom server list. */
export const FALLBACK_BLOSSOM = ['https://blossom.primal.net'];

export const pool = new RelayPool();
export const eventStore = new EventStore();
createEventLoaderForStore(eventStore, pool, { lookupRelays: LOOKUP_RELAYS, extraRelays: LOOKUP_RELAYS });

NostrConnectSigner.pool = pool;

const ACCOUNTS_KEY = 'vr-portal:accounts';
const ACTIVE_KEY = 'vr-portal:active-account';

export const accounts = new AccountManager();
registerCommonAccountTypes(accounts);

/** Restore saved accounts; a stored account whose type no longer loads is dropped. */
export function restoreAccounts() {
  try {
    accounts.fromJSON(JSON.parse(localStorage.getItem(ACCOUNTS_KEY) ?? '[]'), true);
    const active = localStorage.getItem(ACTIVE_KEY);
    const account = active ? accounts.getAccount(active) : undefined;
    if (account) accounts.setActive(account);
  } catch (e) {
    console.warn('Could not restore saved accounts', e);
  }
  accounts.accounts$.subscribe(() => localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts.toJSON(true))));
  accounts.active$.subscribe((account) => {
    if (account) localStorage.setItem(ACTIVE_KEY, account.id);
    else localStorage.removeItem(ACTIVE_KEY);
  });
}

function use(account: ExtensionAccount | NostrConnectAccount | PrivateKeyAccount) {
  const existing = accounts.getAccount(account.id) ?? accounts.getAccountForPubkey(account.pubkey);
  if (existing && existing.type === account.type) {
    accounts.replaceAccount(existing, account);
  } else accounts.addAccount(account);
  accounts.setActive(account);
  return account;
}

export async function loginExtension() {
  if (!('nostr' in window)) throw Error('No Nostr extension found in this browser');
  return use(await ExtensionAccount.fromExtension());
}

export async function loginBunker(uri: string) {
  const signer = await NostrConnectSigner.fromBunkerURI(uri.trim());
  return use(new NostrConnectAccount(await signer.getPublicKey(), signer));
}

/**
 * Sign in through the bunker a NIP-05 address points at. This works with
 * signers that answer as the user's own key (Amber, nsecbunker); `onLookup`
 * hears when the lookup is done and the signer is being asked.
 */
export async function loginNip05(text: string, onLookup?: (relays: string[], guessed: boolean) => void) {
  const address = parseNip05(text);
  if (!address) throw Error('Enter a bunker:// link or a name@domain address');
  const { uri, pubkey, guessed } = await resolveNip05Bunker(address);
  onLookup?.(new URL(uri).searchParams.getAll('relay'), guessed);
  const signer = await NostrConnectSigner.fromBunkerURI(uri);
  const user = await signer.getPublicKey();
  if (user !== pubkey) {
    await signer.close().catch(() => {});
    throw Error(`The signer answered with a different key than ${address.name}@${address.domain}`);
  }
  return use(new NostrConnectAccount(user, signer));
}

/** Start a nostrconnect:// login: show `uri` as a QR, then await `done`. */
export function startNostrConnect() {
  const signer = new NostrConnectSigner({ relays: SIGNER_RELAYS });
  const uri = signer.getNostrConnectURI({ name: 'Print Portal VR', url: location.origin });
  const controller = new AbortController();
  const done = (async () => {
    try {
      await signer.waitForSigner(controller.signal);
    } catch (e) {
      await signer.close().catch(() => {});
      throw e;
    }
    return use(new NostrConnectAccount(await signer.getPublicKey(), signer));
  })();
  return { uri, done, cancel: () => controller.abort() };
}

export function loginPrivateKey(key: string) {
  const value = key.trim();
  if (!value) throw Error('Enter an nsec or a hex private key');
  return use(PrivateKeyAccount.fromKey(value));
}

export function generateAccount() {
  return use(PrivateKeyAccount.generateNew());
}

export function signOut() {
  const account = accounts.active;
  if (!account) return;
  accounts.clearActive();
  accounts.removeAccount(account);
  if (account.signer instanceof NostrConnectSigner) void account.signer.close();
}

/** The active account as the login proof signer. */
export function activeSigner(): ProofSigner {
  const account = accounts.active;
  if (!account) throw Error('Sign in first');
  return {
    getPublicKey: async () => account.pubkey,
    signEvent: (template) => account.signEvent(template),
  };
}

export interface Profile {
  name: string;
  picture?: string;
}

/** The user's display name and picture, or a short key when the profile does not load in time. */
export async function loadProfile(pubkey: string, timeoutMs = 6000): Promise<Profile> {
  const profile = await castUser(pubkey, eventStore).profile$.$first(timeoutMs, undefined);
  const fallback = `${pubkey.slice(0, 8)}…${pubkey.slice(-4)}`;
  if (!profile) return { name: fallback };
  return { name: (getDisplayName(profile.metadata, fallback) || fallback).slice(0, 40), picture: getProfilePicture(profile.metadata) };
}

/** The user's BUD-03 Blossom servers, falling back to a public default. */
export async function blossomServers(pubkey: string, timeoutMs = 6000): Promise<string[]> {
  const servers = await castUser(pubkey, eventStore).blossomServers$.$first(timeoutMs, undefined);
  const https = (servers ?? []).filter((url) => url.protocol === 'https:').map((url) => url.origin);
  return https.length ? https.slice(0, 3) : FALLBACK_BLOSSOM;
}
