# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A private print service in two parts that share one protocol:

- **`server/`**: a Bun + SQLite ContextVM (CVM) server. It runs on a small machine attached to a printer. It connects *outbound* to Nostr relays and to the local CUPS Unix socket. It serves no HTTP and never announces itself (`isAnnouncedServer: false`); clients need its nprofile, which it prints on startup.
- **`src/`**: a Svelte 5 NIP-5D napplet (sandboxed iframe) that queues PDF print jobs on that server over NAP-CVM.

Access is an **npub allowlist**. Only enabled rows in the `users` table may log in. One owner pubkey (`FIRST_ADMIN`) seeds the table, and admins manage the rest through `admin_*` tools.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm dev                     # napplet in Kehto Paja (live CVM relays; PAJA_RELAYS, VITE_PORT, VITE_PRINT_SERVER, PAJA_NO_OPEN=1)
pnpm dev:server              # server with bun --watch (needs FIRST_ADMIN, PRINTERS)
pnpm verify                  # test:guidance + test:server + type-check + build
pnpm test:conformance        # build, then run napplet-conformance on dist/ (real Chromium)
pnpm test:conformance:ui     # same, with a live runtime UI
pnpm --filter @napplet-print-portal/server pubkey   # print the server nprofile

# Single tests
cd server && bun test tests/portal.test.ts -t "<test name substring>"
node --test --test-name-pattern "<name>" tests/guidance.test.mjs
```

Run the server: `FIRST_ADMIN=npub1... PRINTERS=office pnpm --filter @napplet-print-portal/server start`. Optional env vars: `RELAY` (comma-separated relay URLs), `DATA_DIR` (default `server/.data/`, which holds `portal.sqlite` and `server.key`), `PRINT_NSEC_FILE` (a read-only operator key that overrides the generated one), and `CUPS_SOCKET` (default `/run/cups/cups.sock`). The host needs `python3-cups`. Run one process per data directory.

`type-check` runs `svelte-check --fail-on-warnings` on the napplet and `tsc` on the server, so Svelte warnings fail it.

## Architecture

**Shared code.** The server imports `src/protocol.ts` (proof kind 21316, `CHUNK_BYTES` 12 KiB, `MAX_BYTES` 2 MiB, `Account` and `Job` shapes) and `src/address.ts` (nprofile/hex parsing) through `../../src/...`. Keep both files pure, with no `@napplet/sdk` imports. The default relay list exists twice, in `src/address.ts` and `server/src/keys.ts`; keep them in sync.

**Server layers** (`server/src`):
- `index.ts` wires everything together. It validates `PRINTERS` (the CUPS queue allowlist), opens SQLite, bootstraps `FIRST_ADMIN` only when `users` is empty, and connects `NostrServerTransport` with `EncryptionMode.REQUIRED` and `injectClientPubkey`. It runs `portal.expire()` every 60 s.
- `cvm.ts` defines every MCP tool through one `tool(name, zodShape, access, run)` helper. `access` is `public`, `user` or `admin`. The CVM client pubkey (`_meta.clientPubkey`) is the *session* key. It is not the user. `auth_challenge` issues a nonce for that session. `login` checks a signed kind-21316 proof with tags `p`=server, `session`, `challenge` and `alt`="Print Portal login", then binds session→user for 1 hour. Sessions and challenges live **in memory**, so a restart signs everyone out. Tool errors are returned as `isError` text, never thrown.
- `portal.ts` (`Portal`) holds all state and policy: the schema (`users`, `uploads`, `chunks`, `jobs`, `audit`), allowlist checks (`user()` throws unless the account exists and is enabled), admin edits with an audit row, and the "last enabled admin" invariant, which is checked inside the edit transaction. Admin rights and print rights are separate. `users.printers` is a comma-separated queue grant, so the bootstrap admin cannot print until they grant themselves a queue.
- `cups.ts` / `cups_bridge.py` form the `Queue` adapter. Each operation spawns `/usr/bin/python3 -I cups_bridge.py` (10 s timeout), and the PDF travels on stdin. `listQueues()` (used to help at startup when `PRINTERS` is unset) falls back to `lpstat -e`. Tests swap in a fake `Queue`. `scripts/test-cups.py` is an integration smoke test against a private, throwaway `cupsd` with a paused null queue; it never touches the system CUPS.

**Print flow** (in the order the napplet calls the tools):
1. `uploads_begin(id, size, sha256)`. The id is a client UUID. The call is idempotent and returns the chunk positions already stored, which lets an upload resume. Each user may have at most 3 pending uploads, and each expires after 15 minutes.
2. `uploads_put(id, pos, base64)`. Each chunk sits at a multiple of `CHUNK_BYTES`. A chunk must be canonical base64, and re-sending a position with different bytes is rejected.
3. `jobs_submit(id, printer)`. This checks the digest and the `%PDF-` header, then enforces the daily quota (per UTC day). It commits the job with status `unknown` **before** the CUPS handoff. It never resubmits: a retry with the same id returns the existing job. `unknown` means the handoff could not be confirmed. The job UUID is also the CUPS job title; filenames never reach the server.
4. `jobs_get` / `jobs_cancel` (and the `admin_` variants) ask CUPS again for the status of any job that is not in a terminal state.

**Napplet** (`src`): `main.ts` mounts the app and applies the optional theme. `ui/App.svelte` requires the `identity`, `outbox`, `cvm` and `fs` domains, then renders `ui/Portal.svelte` with a `{#key user}`. `api.ts` contains `client()`, which wraps `cvm.callTool`; it re-checks the shell identity on each call and publishes the login proof with `outbox.publish(..., { toOutbox: false, relays: server.relays })`. It also contains `pickPdf()`, which reads the file through `fs` in chunks and hashes it. Vite produces one self-contained `dist/index.html` (`nip5aManifest`, `artifactMode: 'single-file'`). The manifest's `requires` and `optional` lists live in `vite.config.ts`.

**Tests.** `server/tests/portal.test.ts` covers the full multi-account flow over `InMemoryTransport`, with proofs signed by nostr-tools and a fake CUPS adapter. It never prints. `tests/guidance.test.mjs` is a static lint across the repository. It enforces napplet rules: no `@napplet/shim` import, no direct `window.napplet.*` calls in `src/`, no RELAY calls in `main.ts`, single-file artifact mode, no title header, and that this file and `README.md` contain `npx skills add napplet/napplet`. Keep that string here.

## Committing

Commit after each significant change: a feature, a fix, a dependency bump or a docs rewrite. Do not leave finished work uncommitted. Run `pnpm verify` first, and also `pnpm test:conformance` when `src/` or the napplet dependencies changed. Other sessions often work in this tree at the same time, so check `git status` and `git diff --cached` before committing, and commit only your own files with `git commit --only -- <paths>`.

## Napplet rules (`src/` only)

- Install the agent skills with `npx skills add napplet/napplet` and follow `napplet-make`, `napplet-ui` and `napplet-sdk`. `docs/context-map.md` lists which doc covers which boundary.
- Call shell capabilities through `@napplet/sdk` only. Do not import `@napplet/shim`. Do not use direct `fetch`, `WebSocket` or `EventSource`, or `localStorage`/`sessionStorage`, and do not touch keys, relay pools or host DOM.
- Do not use `<form>`: the sandbox lacks `allow-forms`, so submit handlers never fire. Use button `onclick` and Enter `onkeydown` instead.
- Use OUTBOX for Nostr reads and publishes; use RELAY only as an explicit escape hatch. Do not invent NAP names or wire formats (see `docs/new-nap-proposals.md`).
- Build an applet, not a page: no name, masthead or footer. Keep the compact defaults in `src/styles.css`, keep the layout working at any frame size (check `200×160`, `320×560`, `900×600` and full screen in both themes), and apply the theme to the whole surface.
