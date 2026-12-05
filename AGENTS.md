# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A private print service in two parts that share one protocol:

- **`server/`**: a Bun + SQLite ContextVM (CVM) server. It runs on a small machine attached to a printer. It connects *outbound* to Nostr relays, to the local CUPS Unix socket and, for large documents, over HTTPS to the file host holding the encrypted blob (never to loopback or private addresses). It serves no HTTP and never announces itself (`isAnnouncedServer: false`); clients need its nprofile, which it prints on startup.
- **`src/`**: a Svelte 5 NIP-5D napplet (sandboxed iframe) that queues print jobs (PDF, images, PostScript, plain text) on that server over NAP-CVM.

Access is an **npub allowlist**. Only enabled rows in the `users` table may log in. One owner, set by `OWNER` on every start and never stored, manages accounts and roles; delegated admins manage print jobs and per-queue printer access.

## Commands

```bash
bun install --frozen-lockfile
bun run dev                     # napplet in Kehto Paja (live CVM relays; PAJA_RELAYS, VITE_PORT, VITE_PRINT_SERVER, PAJA_NO_OPEN=1)
bun run dev:server              # server with bun --watch (needs PRINTERS; pass the owner npub or set OWNER)
bun run verify                  # test:guidance + test:server + type-check + build
bun run test:conformance        # build, then run napplet-conformance on dist/ (real Chromium)
bun run test:conformance:ui     # same, with a live runtime UI
bun run cli pubkey   # print the server nprofile
bun run cli link     # print a Kehto Paja NAP-INTENT link that opens the napplet on this server
docker build -t print-portal .   # server image with a bundled cupsd (see README, "Run with Docker")

# Single tests
cd server && bun test tests/portal.test.ts -t "<test name substring>"
bun test --test-name-pattern "<name>" tests/guidance.test.mjs
```

Run the server: `FIRST_ADMIN=npub1... PRINTERS=office bun run cli serve`. Optional env vars: `RELAYS` (comma-separated CVM relay URLs; `RELAY` is the legacy name), `DATA_DIR` (default `server/.data/`, which holds `portal.sqlite` and `server.key`), `PRINT_NSEC` (an nsec or hex server key, used by Docker) or `PRINT_NSEC_FILE` (a read-only operator key file), either of which overrides the generated one, `CUPS_SOCKET` (default `/run/cups/cups.sock`) and `MAX_BLOB_MIB` (or `serve --max-blob-mib`; the largest document the server downloads as an encrypted blob, default 50, `0` turns downloads off). The host needs a local CUPS scheduler. Run one process per data directory.

`type-check` runs `svelte-check --fail-on-warnings` on the napplet and `tsc` on the server, so Svelte warnings fail it.

## Architecture

**Shared code.** The server imports `src/protocol.ts` (proof kind 21316, `CHUNK_BYTES` 12 KiB, `MAX_BYTES` 2 MiB, `Account` and `Job` shapes) `src/address.ts` (nprofile/hex parsing) and `src/blob.ts` (BUD-10 `blossom:` URIs, AES-256-GCM document encryption) through `../../src/...`. Keep these files pure, with no `@napplet/sdk` imports. The default relay list exists twice, in `src/address.ts` and `server/src/keys.ts`; keep them in sync.

**Docker.** `Dockerfile` builds the server image (hoisted production install of the server workspace, plus `src/` for the shared modules) with a bundled `cupsd` from Debian. `docker/entrypoint.sh` runs as root: when `CUPS_PRINTERS` (`name=ipp://…` pairs) is set it starts `cupsd` with `docker/cupsd.conf` (Unix socket only, no network port) and adds one `lpadmin -m everywhere` queue per printer, defaulting `PRINTERS` to their names, then runs `src/cli.ts` as the `bun` user with `DATA_DIR=/data`. Without `CUPS_PRINTERS` no `cupsd` starts: mount the host's `/run/cups` (read-only works) and set `PRINTERS`. CUPS refuses group-writable config files, so the Dockerfile copies them into `/etc/cups` with `--chmod=644`. `compose.yaml` runs it; `.github/workflows/docker.yml` runs `bun run verify` and publishes multi-arch images to GHCR.

**Server layers** (`server/src`):
- `index.ts` wires everything together. It validates `PRINTERS` (the CUPS queue allowlist), opens SQLite, sets the owner from a positional key, `OWNER` or `FIRST_ADMIN` on every start (`Portal.setOwner` creates or enables the owner's account as an admin; `accounts` is a temp view that flags that key, so ownership is never stored), and connects `NostrServerTransport` with `EncryptionMode.REQUIRED` and `injectClientPubkey`. It runs `portal.expire()` every 60 s.
- `cvm.ts` defines every MCP tool through one `tool(name, zodShape, access, run)` helper. `access` is `public`, `user`, `admin` or `owner`. The CVM client pubkey (`_meta.clientPubkey`) is the *session* key. It is not the user. `auth_challenge` issues a nonce for that session. `login` checks a signed kind-21316 proof with tags `p`=server, `session`, `challenge` and `alt`="Print Portal login", then binds session→user for 1 hour. Sessions and challenges live **in memory**, so a restart signs everyone out. Tool errors are returned as `isError` text, never thrown.
- Logging is plain `console.log`, always on: one readable sentence per event, users named with `who()` (a short npub) and errors with `errorText()`, both from `portal.ts`. Only unexpected failures use `console.error`.
- `portal.ts` (`Portal`) holds all state and policy: the schema (`users`, `uploads`, `chunks`, `jobs`, `audit`), allowlist checks (`user()` throws unless the account exists and is enabled), admin edits with an audit row, and the protected owner invariant, which is checked inside the edit transaction. Admin rights and print rights are separate. `users.printers` is a comma-separated queue grant, so the owner cannot print until they grant themselves a queue. `grant()` (tool `admin_printers_grant`) lets any admin toggle one queue for one existing account, with an audit row; only the owner may change the owner's grants. `admin_printers_list` returns queue stats and a page of accounts with their grants.
- `blob.ts` downloads blob documents (`makeDownloader`): candidates from the given URLs, BUD-10 server hints and the author's BUD-03 list (kind 10063 through the relay pool), HTTPS only, through a DNS lookup that refuses non-public addresses (`publicLookup`), byte-capped, hash-checked, 2 minutes in all. `Portal` takes it as `BlobPolicy` (null when downloads are off), so tests inject a fake.
- `cups.ts` sends IPP over HTTP directly on the local Unix socket using a pure JS codec. It lists queues, reads each queue's `document-format-supported`, and submits documents without a subprocess. `scripts/cups.test.ts` exercises a private, throwaway `cupsd` with a paused null queue.

**Public spec.** `specs/cvm-print-portal.md` documents every CVM tool (arguments, results, errors, access) for third-party clients and servers. Update it in the same commit whenever a tool, its schema, a limit or an error message in `cvm.ts`, `portal.ts` or the shared `src/` modules changes.

**Print flow** (in the order the napplet calls the tools):
1. `uploads_begin(id, size, sha256, blob?)`. The id is a client UUID. The call is idempotent and returns the chunk positions already stored, which lets an upload resume. Each user may have at most 3 pending uploads, and each expires after 15 minutes. Documents over 2 MiB instead pass `blob` (ciphertext URLs, its SHA-256, the AES-GCM key and nonce): the napplet encrypts the file, uploads it through optional NAP-UPLOAD, and skips step 2; `jobs_submit` downloads and decrypts it before recording the job. The server sets the blob limit and reports it as `printers_list().max_blob_bytes` (0 = no downloads); the napplet takes its file limit from that.
2. `uploads_put(id, pos, base64)`. Each chunk sits at a multiple of `CHUNK_BYTES`. A chunk must be canonical base64, and re-sending a position with different bytes is rejected.
3. `jobs_submit(id, printer, options?)`. Optional per-job settings (copies up to 10, paper, sides, color mode, orientation, print-scaling, pages per sheet, page ranges, borderless) live in `src/print-options.ts` (shared and pure). `checkOptions` refuses any value the queue does not list in its CUPS capabilities (`Portal.capabilities`, cached for a minute, also returned by `printers_list` as `options`); the checked settings are stored as JSON in `jobs.options` and sent as IPP job template attributes. It then checks the digest, sniffs the format from magic bytes (`src/formats.ts`, shared and pure) and refuses it unless `Portal.formats(printer)` offers it (PDF always, other formats only when CUPS lists them; `printers_list` returns the same map), then enforces the daily quota (per UTC day). It commits the job with status `unknown` **before** the CUPS handoff. It never resubmits: a retry with the same id returns the existing job. `unknown` means the handoff could not be confirmed. `jobs.reason` carries why a job was rejected, held, stopped, cancelled or failed (from CUPS's status message or `job-state-reasons`) or why it is `unknown`; the napplet shows it under the job. The job UUID is also the CUPS job title; filenames never reach the server.
4. `jobs_get` / `jobs_cancel` (and the `admin_` variants) ask CUPS again for the status of any job that is not in a terminal state.

**Napplet** (`src`): `main.ts` mounts the app and applies the optional theme. `ui/App.svelte` requires the `identity`, `outbox` and `cvm` domains (when any is missing, or there is no shell at all, it shows a notice listing each required and optional domain, whether the shell offers it, and the fallback for optional ones), then renders `ui/Portal.svelte` with a `{#key user}`. Portal is all tabs: Print, Jobs, Printers (admins) and Accounts (owner). `api.ts` contains `client()`, which wraps `cvm.callTool`; it re-checks the shell identity on each call and publishes the login proof with `outbox.publish(..., { toOutbox: false, relays: server.relays })`. It also contains `pickDocument()`, which reads the file through optional `fs` in chunks, sniffs its format and hashes it, and `readDocumentFile()`, the fallback for a hidden `<input type="file">` when the shell lacks `fs`. `ui/Preview.svelte` previews the picked file: images through a `blob:` URL, PDFs through `pdf.ts`, which lazily loads the pdf.js legacy build and runs its worker on the main thread (`globalThis.pdfjsWorker`), because the shell CSP sets `worker-src 'none'` and `connect-src 'none'`. The `pdfjsWithoutFetch` plugin in `vite.config.ts` renames pdf.js's `fetch(` calls at build time so the conformance scan for `fetch(` passes; pdf.js only ever gets bytes. `loadRecent`/`saveRecent` keep the recently used servers (`src/recent.ts`, pure) in optional NAP-STORAGE under `recent-servers:<user>`, and silently skip when the domain is absent. `profiles.svelte.ts` resolves profile names lazily through optional NAP-COMMON (`common.getProfile`) into a session cache; `names.ts` (pure) sanitizes untrusted kind-0 names and falls back to an abbreviated key. Vite produces one self-contained `dist/index.html` (`nip5aManifest`, `artifactMode: 'single-file'`). The manifest's `requires` and `optional` lists come from `src/naps.ts` (shared and pure), which also feeds that notice; change domains there, not in `vite.config.ts`. The icon is `assets/icon-source.png` (1920 px original); `assets/icon-256.png` is embedded in the manifest through `nip5aManifest({ icon })` and `assets/icon-512.png` is the Zapstore listing icon in `.napplet/config.yaml`. Keep `assets/` out of Vite's `public/`: deploy refuses any extra file in `dist/`. `src/intent.ts` (shared and pure) defines the NAP-INTENT entry point: the manifest advertises archetype `print` with `napplet:print/open` and the parameter `server`; Portal subscribes with `intent.onDelivery` when the optional `intent` domain exists, validates the payload with `intentServer()`, and connects (signing out of another server first). `pajaIntentLink()` builds the Kehto Paja share link printed by `bun run cli link` and shown, with `printOpenUri()`, in `ui/ShareDialog.svelte` (Printers tab → Share…). Both name the published napplet through `NAPPLET_NADDR` in `src/intent.ts`.

**Tests.** `server/tests/portal.test.ts` covers the full multi-account flow over `InMemoryTransport`, with proofs signed by nostr-tools and a fake CUPS adapter. It never prints. `tests/guidance.test.mjs` is a static lint across the repository. It enforces napplet rules: no `@napplet/shim` import, no direct `window.napplet.*` calls in `src/`, no RELAY calls in `main.ts`, single-file artifact mode, no title header, and that this file and `README.md` contain `bunx --bun skills add napplet/napplet`. Keep that string here.

## Committing

Commit after each significant change: a feature, a fix, a dependency bump or a docs rewrite. Do not leave finished work uncommitted. Run `bun run verify` first, and also `bun run test:conformance` when `src/` or the napplet dependencies changed. Other sessions often work in this tree at the same time, so check `git status` and `git diff --cached` before committing, and commit only your own files with `git commit --only -- <paths>`.

## Napplet rules (`src/` only)

- Install the agent skills with `bunx --bun skills add napplet/napplet` and follow `napplet-make`, `napplet-ui` and `napplet-sdk`. `docs/context-map.md` lists which doc covers which boundary.
- Call shell capabilities through `@napplet/sdk` only. Do not import `@napplet/shim`. Do not use direct `fetch`, `WebSocket` or `EventSource`, or `localStorage`/`sessionStorage`, and do not touch keys, relay pools or host DOM.
- Do not use `<form>`: the sandbox lacks `allow-forms`, so submit handlers never fire. Use button `onclick` and Enter `onkeydown` instead.
- Use OUTBOX for Nostr reads and publishes; use RELAY only as an explicit escape hatch. Do not invent NAP names or wire formats (see `docs/new-nap-proposals.md`).
- Build an applet, not a page: no name, masthead or footer. Keep the compact defaults in `src/styles.css`, keep the layout working at any frame size (check `200×160`, `320×560`, `900×600` and full screen in both themes), and apply the theme to the whole surface.
