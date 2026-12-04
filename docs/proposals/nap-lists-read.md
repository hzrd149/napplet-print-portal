# Draft: read a list through NAP-LISTS (`lists.get`)

> **Status: draft PR body for `https://github.com/napplet/naps`.** This napplet does
> not use or ship this surface. The operation name and message shapes below are
> proposals for review, not an accepted NAP. See `docs/new-nap-proposals.md`.

## Problem

NAP-LISTS lets a napplet add and remove items on the signed-in user's NIP-51
lists. The shell looks up the list, merges the items, encrypts private items,
signs and publishes. But a napplet cannot read those items back:

- NAP-LISTS has `supported()`, `add()` and `remove()`, and no read call.
- `outbox.query` can fetch the list event, but private items sit in the
  encrypted `content`. Napplets have no decrypt API, and should not have one.

So a napplet can write a private list that it can never show, check for
duplicates or sync from another device. The motivating case is a print portal
that wants a private list of favorite print servers following the user across
shells and devices. The same gap affects private bookmarks, mutes, relay sets and
follow sets.

### Non-goals

- A general NIP-04 or NIP-44 decrypt API.
- Reading another user's private items.
- Decrypting arbitrary events or ciphertext.
- Live subscriptions to list changes (possible in a later version).

## Why existing NAPs are insufficient

| Option | Why it does not work |
| --- | --- |
| `outbox.query` | Returns the event with private items still encrypted. |
| `storage` | Stays in one shell on one device, with no Nostr sync. |
| A decrypt API | Gives napplets a key oracle: any ciphertext sent to the user could be decrypted. That is the wrong boundary. |
| Public list items | Readable, but they reveal the list to everyone. |

The shell already decrypts private items to merge them during `add` and
`remove`. Returning those same items to the napplet that may edit the list adds
no new key authority.

## Proposed operation

The proposal extends NAP-LISTS and adds no new domain.

```ts
interface ListsApi {
  // existing: supported(), add(), remove()
  get(list: ListRef, options?: ListGetOptions): Promise<ListGetResult>;
}

interface ListGetOptions {
  /** Which items to return. Default 'all'. */
  visibility?: 'public' | 'private' | 'all';
}

interface ListGetResult {
  ok: boolean;
  /** Items in list order; each carries its `visibility`. */
  items?: ListItem[];
  /** Id of the list event the items came from. */
  eventId?: string;
  /** `created_at` of that event. */
  updatedAt?: number;
  error?: ListErrorCode;
  reason?: string;
}

interface ListSupport {
  // existing fields…
  /** The runtime answers `lists.get` for this list. */
  readable?: boolean;
}
```

The wire messages mirror `lists.add`:

```ts
{ type: 'lists.get', id, list: ListRef, options?: ListGetOptions }
{ type: 'lists.get.result', id, ok, items?, eventId?, updatedAt?, error?, reason? }
```

`ListItem` is reused unchanged. The shell maps NIP-51 tags to `itemType`,
`value`, `relay` and `label`, and sets `visibility` for every item.

## Security, privacy and consent

The shell reads only the signed-in user's own lists, and only the kinds and types
it reports in `supported()`. It decrypts only the private items of the one list
requested, never caller-supplied ciphertext. Reading private items needs user
consent per napplet and list, like private writes; a refusal returns
`user-denied`. Shells may limit reads to napplets the user has approved for that
list, and may return public items while refusing private ones.

## Lifecycle and errors

- The call is read-only and idempotent. The shell answers from its newest known
  copy of the replaceable or addressable event, and may refresh it from the
  user's outbox relays first.
- A list that does not exist returns `ok: true, items: []`, or `list-not-found`
  when the shell cannot tell whether it is missing or just not fetched yet.
- Errors reuse `ListErrorCode`: `unsupported-list`, `invalid-list-ref`,
  `missing-identifier`, `list-not-found`, `list-unavailable`,
  `private-items-unsupported`, `decrypt-failed`, `not-signed-in`,
  `user-denied`, `unsupported`.
- Napplets should treat a missing `lists.get` (or `readable` absent) as "cannot
  read" and fall back to local `storage`.

## Examples

Napplet (the print portal's planned favorites):

```ts
import { lists } from '@napplet/sdk';

const LIST = { type: 'follow-set', identifier: 'print-servers' } as const;

// Star a server: a private pubkey item with a relay hint.
await lists.add(LIST, [{ itemType: 'pubkey', value: pubkey, relay, label, visibility: 'private' }], {
  create: true,
  title: 'Print servers',
});

// Proposed: read the list back on any device.
const result = await lists.get(LIST, { visibility: 'private' });
const favorites = result.ok ? (result.items ?? []) : loadLocalFallback();
```

Shell handler outline:

1. Check the user is signed in and the napplet is allowed to read this list.
   Prompt for consent before decrypting private items.
2. Resolve `ListRef` to kind and `d` tag, as for `lists.add`.
3. Load the newest event through the outbox model.
4. Map public tags to `ListItem`s. Decrypt `content` with the signer (NIP-44,
   accepting legacy NIP-04 as NIP-51 allows) and map those tags as private items.
5. Reply with `lists.get.result`.

## Compatibility

The change is purely additive. Shells without it reply `unsupported`, or simply
omit `readable` in `supported()`. Existing `add` and `remove` behavior does not
change.

## Planned use in this napplet

The napplet will be built only once this proposal is living and `@napplet/sdk`
exposes `lists.get`.

- Declare `lists` as an optional domain.
- Store favorites as private `pubkey` items, with the server's first relay as the
  hint, in a kind 30000 follow set with `d` set to `print-servers`.
- Show a ☆/★ toggle on recent servers and on the connected server, with
  favorites sorted first on the connect screen.
- Keep the NAP-STORAGE recent list as the fallback when `lists.get` is missing.
