# Print Portal CVM interface

Status: draft, describes server version `0.2.0` (`server/src/cvm.ts`).

This document specifies the ContextVM (CVM) tools a Print Portal server exposes, so that other napplets, clients and compatible servers can interoperate with it. The source of truth is the code; if the two disagree, the code wins and this document should be fixed.

## 1. Transport

- The server is a [ContextVM](https://contextvm.org) MCP server reached over Nostr relays. It does not serve HTTP.
- **Encryption is required.** The server refuses unencrypted CVM messages.
- The server is **not announced**: it publishes no server announcement, profile or relay list. A client needs the server address out of band.
- **Server address.** An `nprofile` carrying the server pubkey and the relays it listens on. A bare 64-character hex pubkey is also accepted, and means the default relays: `wss://relay.contextvm.org` and `wss://bucket.coracle.social`.
- **Session key.** The pubkey that signs a client's CVM messages is that client's *session key*. It need not be, and usually is not, the user's own key: the user is bound to a session through the login proof (§3).
- **Limits.** The server holds at most 256 concurrent CVM sessions.

### 1.1 Results and errors

Every tool returns an MCP `CallToolResult`:

- **Success.** `structuredContent` holds the result object, and `content[0].text` holds the same object as JSON. Read `structuredContent` first, and fall back to parsing the text.
- **Failure.** `isError: true`, with `content[0].text` a human-readable message. Tools never throw a protocol-level error for a policy or validation failure, and messages are meant to be shown to the user as-is.
- **Malformed arguments.** These fail schema validation in the MCP layer before the tool runs.

Error messages that any authenticated tool may return:

| Message | Meaning |
| --- | --- |
| `Sign in again` | No live login for this session key, or it expired (1 hour). |
| `Account not enabled on this server` | The bound user was removed or disabled. |
| `Administrator required` | The tool needs `admin` access. |
| `Server owner required` | The tool needs `owner` access. |
| `Print server is shutting down` | The server is draining; retry later. |

### 1.2 Access levels

| Level | Who may call |
| --- | --- |
| `public` | Any session key; no login needed. |
| `user` | A session logged in as an **enabled** account. |
| `admin` | As `user`, and the account has `admin = 1`. |
| `owner` | As `user`, and the account is the server owner (exactly one per server, chosen by the operator's configuration at startup). |

The level is checked again on every call against the current database row, so revoking a right takes effect immediately.

## 2. Shared constants and types

These are defined in `napplet/src/protocol.ts`, `napplet/src/formats.ts` and `napplet/src/print-options.ts`.

| Name | Value |
| --- | --- |
| `PROOF_KIND` | `21316` |
| `CHUNK_BYTES` | `12288` (12 KiB) |
| `MAX_BYTES` | `2097152` (2 MiB), the limit for chunked uploads |
| Blob limit | Set by the operator (default 50 MiB, `0` = no downloads); reported as `printers_list().max_blob_bytes` |
| `MAX_COPIES` | `10` |
| Session lifetime | 3600 s from login |
| Challenge lifetime | 300 s |
| Upload lifetime | 900 s from `uploads_begin` |
| Pending uploads per user | 3 |

**Formats.** These MIME types may be printed. PDF is always offered; each of the others only when the CUPS queue lists it in `document-format-supported`.

`application/pdf`, `image/jpeg`, `image/png`, `image/gif`, `image/tiff`, `application/postscript`, `text/plain`

The server identifies the format from the uploaded bytes (magic numbers; strict UTF-8 without control characters other than tab, LF, FF and CR for text). It never trusts a client-declared type or filename.

```ts
type Hex64 = string; // /^[0-9a-f]{64}$/, lowercase
type Uuid = string;  // RFC 4122 UUID, chosen by the client

interface Account {
  pubkey: Hex64;
  admin: 0 | 1;
  owner: 0 | 1;
  enabled: 0 | 1;
  printers: string;   // comma-separated queue names granted to this account; '' = none
  daily_jobs: number; // jobs allowed per UTC day
}

interface Job {
  id: Uuid;
  owner: Hex64;
  printer: string;
  status: JobStatus;
  created: number;    // Unix milliseconds
  cups_id: number | null;
  options: string;    // the checked PrintOptions as JSON; '{}' = queue defaults
  reason: string | null; // why it was rejected, held, stopped, cancelled or failed, or why it is unknown
}

type JobStatus =
  | 'unknown'                // committed, but the CUPS handoff is unconfirmed or CUPS has no record
  | 'accepted'               // CUPS returned a job id
  | 'queued' | 'held' | 'printing' | 'stopped'
  | 'cancellation requested' // a cancel was sent to CUPS
  | 'completed' | 'cancelled' | 'failed' | 'rejected'; // terminal
```

`completed`, `cancelled`, `failed` and `rejected` are terminal; the server never changes them again.

`reason` is human-readable text for the person who printed, or `null`. The server sets it from CUPS: the rejection message for `rejected` (for example `CUPS rejected the print job: client-error-document-format-not-supported (0x040a): Unsupported format`); the printer's state message, else its `job-state-reasons` keywords, for `held`, `stopped`, `cancelled` and `failed` (for example `media-empty-error`); and for `unknown`, the error that left the handoff unconfirmed, or `CUPS has no record of this job`. Each status lookup replaces it, except that an `unknown` lookup keeps an earlier explanation. Clients should show it next to the status and must treat it as untrusted text. Servers from before this field existed omit it.

### 2.1 Print capabilities and options

```ts
interface Choice<T> { supported: T[]; default: T | null }

interface PrintCapabilities {
  copies: number;               // most copies the queue allows (the server caps it at MAX_COPIES)
  media: Choice<string>;        // IPP media keywords, e.g. "iso_a4_210x297mm", "na_letter_8.5x11in"
  sides: Choice<string>;        // "one-sided" | "two-sided-long-edge" | "two-sided-short-edge"
  color: Choice<string>;        // print-color-mode: "color" | "monochrome" | "auto" | …
  orientation: Choice<number>;  // orientation-requested: 3 portrait, 4 landscape (only these are offered)
  scaling: Choice<string>;      // print-scaling: "auto" | "auto-fit" | "fit" | "fill" | "none"
  numberUp: Choice<number>;     // pages per sheet, e.g. 1, 2, 4, 6, 9, 16
  pageRanges: boolean;          // the queue accepts page-ranges
  borderless: boolean;          // the queue accepts zero margins on every edge
}

interface PrintOptions {        // every key optional; a missing key leaves the setting to the queue
  copies?: number;              // integer, 1..min(caps.copies, 10)
  media?: string;               // ≤ 64 chars; must be in caps.media.supported
  sides?: string;               // ≤ 64 chars; must be in caps.sides.supported
  color?: string;               // ≤ 64 chars; must be in caps.color.supported
  orientation?: number;         // must be in caps.orientation.supported
  scaling?: string;             // ≤ 64 chars; must be in caps.scaling.supported
  numberUp?: number;            // must be in caps.numberUp.supported
  pages?: string;               // ≤ 200 chars, e.g. "1-3, 5, 7-"; needs caps.pageRanges
  borderless?: boolean;         // needs caps.borderless and a sized media (explicit or the default)
}
```

**Page ranges.**

- A comma-separated list of at most 32 entries.
- Each entry is `N`, `N-M` or `N-`. An open end means through page 9999.
- Pages are 1–9999, and ranges must not overlap.
- The server stores them normalized and sorted, without spaces: `"5, 1-3"` becomes `"1-3,5"`.

**Normalization.** The server stores and sends only what passed the check, in a fixed key order. It drops `copies: 1`, an empty `pages` string, and `borderless: false`. With `borderless: true`, it fills in `media` from the queue default.

An unknown key in `options` is a validation error.

## 3. Login

Logging in binds a session key to a user key for one hour. Sessions live in server memory, so a server restart signs everyone out.

1. Call `auth_challenge` with the session key.
2. Have the **user** sign a kind `21316` event with empty `content` and exactly these tags:

   ```json
   [
     ["p", "<server pubkey>"],
     ["session", "<session from step 1>"],
     ["challenge", "<challenge from step 1>"],
     ["alt", "Print Portal login"]
   ]
   ```

   `created_at` must be within 300 s of the server clock. At most 6 tags of at most 2 elements, each element at most 128 characters.
3. Call `login` with that signed event as `proof`, **from the same session key**.

The server verifies the signature itself, so the proof does not have to be published. The reference napplet publishes it with NAP-OUTBOX to the server's relays only (`toOutbox: false`), because the shell signs through publishing. The proof carries no document information.

A challenge is used once. Asking for a new challenge replaces the previous one for that session.

## 4. Upload and print flow

```
uploads_begin(id, size, digest)        → { positions }   // resume: skip positions already stored
uploads_put(id, pos, data)  × n        → {}              // pos = 0, CHUNK_BYTES, 2·CHUNK_BYTES, …
jobs_submit(id, printer, options?)     → Job
jobs_get(id)                           → Job             // poll while status is not terminal
```

The same client-chosen UUID names the upload and the job it becomes; it is also the CUPS job title. Filenames never reach the server.

### 4.1 Large documents as encrypted blobs

A document larger than `MAX_BYTES` (and any document, if the client prefers) may instead be stored on a file host, encrypted, and downloaded by the server:

```
encrypt document → upload ciphertext to a file host (e.g. Blossom, through NAP-UPLOAD)
uploads_begin(id, size, digest, blob)  → { positions: [] }   // no uploads_put
jobs_submit(id, printer, options?)     → Job                  // the server downloads, verifies and decrypts first
```

- **Encryption.** AES-256-GCM with a fresh random 32-byte key and 12-byte nonce per document. The ciphertext is the GCM output with its 16-byte tag appended, so it is `size + 16` bytes. `size` and `digest` stay those of the plaintext.
- **Locations.** `blob.urls` lists up to 5 locations, tried in order: `https://` URLs as given, then for each BUD-10 URI (`blossom:<sha256>[.<ext>]?xs=<server>&as=<pubkey>&sz=<bytes>`) the `https://<xs>/<sha256>[.<ext>]` of each server hint, then the servers in each `as` author's BUD-03 list (kind 10063, looked up on the print server's relays). At most 10 candidates are tried. A `blossom:` URI whose hash is not `blob.sha256` is ignored.
- **Download rules.** HTTPS only; no host that resolves to a loopback, private, link-local, CGNAT, documentation or multicast address (checked on the address actually connected to); up to 3 redirects; at most `size + 16` bytes; 2 minutes for the whole download. The first candidate whose bytes hash to `blob.sha256` is used.
- **Timing.** The download happens inside `jobs_submit`, before the job is recorded, so a failed download is a plain error and spends no quota. Allow about 3 minutes for that call.
- **Privacy.** The file host sees only ciphertext. The key reaches the server only inside the encrypted ContextVM channel, is kept with the pending upload, and is deleted with it on submit or expiry. The server cannot delete the blob from the host.

## 5. Tools

Arguments are a JSON object. "→" gives the `structuredContent` of a success.

### 5.1 Public

#### `auth_challenge` (public)

- **Arguments:** `{}`
- **Returns:** `{ session: Hex64, challenge: Hex64, server: Hex64 }`
  - `session` is the caller's session key; `challenge` is a random 32-byte nonce; `server` is the server's pubkey.
  - Check that `server` equals the pubkey you meant to contact.
- **Errors:** `Too many pending logins`.

#### `login` (public)

- **Arguments:** `{ proof: NostrEvent }`, the signed event from §3. Its schema:
  - `pubkey` and `id`: Hex64.
  - `kind`: 21316.
  - `created_at`: an integer.
  - `tags`: as in §3.
  - `content`: `""`.
  - `sig`: 128 hex characters.
- **Returns:** the user's `Account`.
- **Errors:**
  - `Invalid login proof`: any check failed (wrong or expired challenge, wrong `p`, `session` or `alt`, clock skew, bad signature).
  - `Account not enabled on this server`.

#### `logout` (public)

- **Arguments:** `{}`
- **Returns:** `{}`. Ends this session's login; always succeeds.

### 5.2 Printing (user)

#### `printers_list` (user)

- **Arguments:** `{}`
- **Returns:**

  ```ts
  {
    printers: string[];                                   // queues the user may print to
    formats: Record<string, string[]>;                    // queue → printable MIME types (§2)
    options: Record<string, PrintCapabilities | null>;    // null: CUPS could not describe the queue right now
    max_blob_bytes: number;                               // largest blob document (§4.1); 0: this server does not download
  }
  ```

  A queue with `options: null` can still print with no options. Capabilities are cached for one minute per queue.

#### `uploads_begin` (user)

- **Arguments:**
  - `id`: Uuid.
  - `size`: integer from 1 to `MAX_BYTES`, or to `max_blob_bytes` with `blob`.
  - `digest`: Hex64, the SHA-256 of the whole document.
  - `blob?`: send the document as an encrypted blob (§4.1) instead of in chunks:

    ```ts
    {
      urls: string[];  // 1–5 entries, each https://… or blossom:…, at most 2048 characters
      sha256: Hex64;   // SHA-256 of the ciphertext
      key: Hex64;      // AES-256-GCM key
      iv: string;      // 24 lowercase hex characters (12-byte nonce)
    }
    ```
- **Returns:** `{ positions: number[] }`, the chunk offsets already stored (always empty with `blob`).
- **Idempotent.** Repeating the call with the same `id`, `size`, `digest` and `blob` resumes the upload.
- **Errors:**
  - `No printer grant`: the account holds no queue.
  - `Upload conflict`: the same `id` with a different owner, size, digest or blob.
  - `Document too large: this print server takes up to N MiB`: over `MAX_BYTES`, or over `max_blob_bytes` with `blob`.
  - `This print server does not download documents`: `blob` sent while `max_blob_bytes` is 0.
  - `Upload limit reached`: 3 pending uploads already.

#### `uploads_put` (user)

- **Arguments:**
  - `id`: Uuid.
  - `pos`: a non-negative integer.
  - `data`: canonical base64, at most `4·CHUNK_BYTES/3` characters.
- **Returns:** `{}`
- **Rules:**
  - `pos` is a multiple of `CHUNK_BYTES` and less than `size`.
  - The decoded length is exactly `min(CHUNK_BYTES, size − pos)`.
  - `data` must re-encode to the identical string, so no whitespace or non-canonical padding.
  - Re-sending a stored chunk with identical bytes is a no-op.
- **Errors:** `No printer grant`, `Upload unavailable` (unknown, expired or not yours), `Invalid chunk`, `Conflicting chunk`, `This upload is downloaded by the server, not sent in chunks` (it was begun with `blob`).

#### `jobs_submit` (user)

- **Arguments:**
  - `id`: Uuid.
  - `printer`: a string of at most 128 characters.
  - `options?`: `PrintOptions` (§2.1).
- **Returns:** the `Job`.
- **Checks, in order:**
  1. **Retry.** If a job with this `id` already exists for the same owner and printer, the server returns it unchanged. It never prints twice. A different owner or printer fails with `Job conflict`.
  2. **Access.** The queue must be configured and granted to the user (`Printer access denied`).
  3. **Options.** Non-empty options are checked against the queue's capabilities. Failures include:
     - `Printer settings are unavailable; try again`
     - `Copies must be between 1 and N`
     - `This printer does not support that paper size`, or `… duplex setting`, `… color mode`, `… orientation`, `… scaling`, `… pages per sheet`
     - `This printer does not support page ranges`, plus page-range parse errors
     - `This printer cannot print borderless`
     - `Choose a paper size to print borderless`
  4. **Upload.** It must be complete and match the digest (`Upload unavailable`, `Incomplete upload`). A blob upload is downloaded and decrypted here (§4.1): `Could not download the document (<host>: <reason>)`, `Could not download the document: no usable https or blossom: location`, `Could not decrypt the document`.
  5. **Format.** The sniffed format must be one this queue accepts (`<printer> cannot print this file type`).
  6. **Quota.** Jobs created since UTC midnight, excluding `rejected` ones, must be under `daily_jobs` (`Daily job quota reached`). Copies do not count separately.
- **Result.** The job is committed with status `unknown` **before** it is handed to CUPS. The status then becomes:
  - `accepted` when CUPS confirms the job;
  - `rejected` when CUPS definitively refuses it;
  - otherwise it stays `unknown`, and a client must not resubmit under a new id just because of `unknown`.
  - `reason` explains a `rejected` or `unknown` result (see `Job`).
- The upload is deleted once the job is committed.

#### `jobs_list` (user)

- **Arguments:** `{ offset?: integer ≥ 0 }`; the default is 0.
- **Returns:** `{ jobs: Job[] }`, the caller's own jobs, newest first, 50 per page. A page with fewer than 50 jobs is the last one.

#### `jobs_get` (user)

- **Arguments:** `{ id: Uuid }`
- **Returns:** the `Job`. If the job is not terminal, the server asks CUPS for its current state first.
- **Errors:** `Job unavailable` (unknown, or not the caller's job).

#### `jobs_cancel` (user)

- **Arguments:** `{ id: Uuid }`
- **Returns:** the `Job`. If CUPS still holds it as queued, held, printing or stopped, the server cancels it and the status becomes `cancellation requested`. Poll `jobs_get` for the final state.
- **Errors:** `Job unavailable`.

### 5.3 Job and printer administration (admin)

#### `admin_jobs_list` (admin)

- **Arguments:** `{ offset?: integer ≥ 0, owner?: Hex64, printer?: string, status?: string }`. Each filter is an exact match; omit it to match everything.
- **Returns:** `{ jobs: Job[] }`, jobs from every account, newest first, 50 per page.

#### `admin_jobs_get` / `admin_jobs_cancel` (admin)

- **Arguments:** `{ id: Uuid }`
- As `jobs_get` and `jobs_cancel`, but for any account's job. An admin cancel writes an audit row.

#### `admin_printers_list` (admin)

- **Arguments:** `{ offset?: integer ≥ 0 }`
- **Returns:**

  ```ts
  {
    printers: { name: string; active: number; today: number }[];
    users: { pubkey; admin; owner; enabled; printers }[];
  }
  ```

  - `printers` covers every configured queue. `active` counts non-terminal jobs; `today` counts jobs created since UTC midnight, excluding rejected ones. Before counting, the server refreshes finished states from CUPS.
  - `users` is one page of accounts, 50 per page, ordered by pubkey. It does not include quotas.

#### `admin_printers_grant` (admin)

- **Arguments:** `{ printer: string, pubkey: Hex64, granted: boolean }`
- **Returns:** `{}`. Grants or revokes one queue for one existing account. It is idempotent, and writes an audit row when something changes.
- **Errors:** `Unknown queue`, `Unknown account`, `Only the server owner can change the owner's printers`.

### 5.4 Account administration (owner)

#### `admin_users_list` (owner)

- **Arguments:** `{ offset?: integer ≥ 0 }`
- **Returns:** `{ queues: string[], users: Account[] }`. `queues` lists every configured queue; `users` is 50 accounts per page, ordered by pubkey.

#### `admin_users_get` (owner)

- **Arguments:** `{ pubkey: Hex64 }`
- **Returns:** `{ account: Account, usage: { jobs_today: number } }`
- **Errors:** `Unknown account`.

#### `admin_users_add` (owner)

- **Arguments:**
  - `pubkey`: Hex64.
  - `printers`: an array of at most 128 queue names.
  - `daily_jobs`: an integer from 0 to 10000.
  - `enabled`: a boolean.
- **Returns:** `{}`. Creates a non-admin account.
- **Errors:** `Unknown queue`, or a database constraint error if the account exists.

#### `admin_users_update` (owner)

- **Arguments:**
  - `pubkey`: Hex64.
  - `printers?`: string[].
  - `previous_printers?`: string.
  - `daily_jobs?`: integer from 0 to 10000.
  - `enabled?`: boolean.
- **Returns:** `{}`. Omitted fields keep their value.
- **Compare-and-set.** When both `printers` and `previous_printers` are given, the update applies only if the stored grant string still equals `previous_printers`. Otherwise it fails with `Printer grants changed. Refresh and reopen this account before editing its grants.`
- **Errors:** `Unknown account`, `Unknown queue`, `The server owner must remain enabled and an administrator`.

#### `admin_users_set_role` (owner)

- **Arguments:** `{ pubkey: Hex64, admin: boolean }`
- **Returns:** `{}`. The owner cannot demote themselves.

#### `admin_users_remove` (owner)

- **Arguments:** `{ pubkey: Hex64 }`
- **Returns:** `{}`. Deletes the account and its pending uploads, and signs out its sessions. Job history is kept.
- **Errors:** `Unknown account`, `Cannot remove the server owner`.

Every owner edit writes an audit row recording the account before and the change.

## 6. Guidance for clients

- **Ids.** Generate one UUID per document, and reuse it for every retry of the same print, from `uploads_begin` to `jobs_submit`. This is what makes retries safe.
- **Before submitting.** Hash the file and sniff its format locally. Check that the format appears in `printers_list().formats[printer]` before uploading.
- **Settings.** Offer only the values listed in `printers_list().options[printer]`. The queue's own `default` values make a good initial selection; omit a key to use the queue default.
- **Status.** Treat `unknown` as "may or may not print". Show it to the user, poll `jobs_get`, and do not resubmit under a fresh id automatically.
- **Sign-in.** On `Sign in again`, run the login flow (§3) again and retry the call.
- **Timeouts.** The reference napplet uses a 20 s timeout per call, and 200 s for `jobs_submit` of a blob. CUPS lookups can take up to 10 s, plus a second per MiB when handing over a document.
- **Large files.** Read `max_blob_bytes` from `printers_list` before accepting a file over `MAX_BYTES`. Keep the blob (urls, key, iv) for a retry: beginning the same `id` with a freshly encrypted blob is an `Upload conflict`.

## 7. Compatibility

- **New fields.** A compatible server may add result fields and new tools. Clients must ignore unknown result fields.
- **Arguments.** A compatible server must not change the meaning of the existing arguments, and must keep `options` strict: reject unknown keys rather than ignore them, so a client never believes a setting was applied when it was not.
