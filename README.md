# napplet-print-portal

A Svelte 5 print napplet (`src/`) and a Bun/SQLite print service (`server/`), laid out like napplet-battleship. All remote operations use encrypted ContextVM tools. The service connects outbound to relays and uses a local CUPS Unix socket. It does not serve HTTP or announce itself publicly.

## Run a server

On Linux install Bun, pnpm, CUPS and the distribution's Python CUPS bindings (`python3-cups` on Debian/Ubuntu). Configure a working CUPS queue first (`lpstat -p`). Run the service as an unprivileged account allowed to submit, inspect and cancel its own CUPS jobs. Set local CUPS sharing and document retention to match your privacy policy. This project does not change the system CUPS configuration.

```sh
pnpm install --frozen-lockfile
FIRST_ADMIN=npub1... PRINTERS=office pnpm --filter @napplet-print-portal/server start
```

Replace the placeholders with your own Nostr public key and configured queue name(s). `FIRST_ADMIN` is used only for an empty database. It grants administration, not print rights. `PRINTERS` is a comma-separated allowlist. `RELAY` optionally selects comma-separated relay URLs; `DATA_DIR` sets the private database/key directory (default `server/.data/`). `PRINT_NSEC_FILE` optionally supplies the server key from a protected file; `CUPS_SOCKET` defaults to `/run/cups/cups.sock`. Run one process per data directory. Back up the database and key securely when stopped. Do not expose CUPS to the internet.

## Use the napplet

Run `pnpm dev` for a Paja preview or load the built `dist/index.html` in a compatible shell. Paste the **server nprofile** printed on startup. Sign in with your shell's Nostr user. The shell needs `identity`, `outbox`, `cvm` and `fs`; `theme` is optional. Login publishes a short-lived signed challenge to the server's relays and sends it over CVM; the proof contains no document information. Each session lasts one hour. There is no reusable print password.

As admin, add a user's npub, select their queues, and set their maximum jobs per UTC day. Edit your own account to grant yourself printing. Users choose a PDF (up to 2 MiB), choose a queue and press Print. The portal uses the queue's default print settings. Transfers use 12 KiB chunks, digest verification and 15-minute upload expiry. Retry a lost submit response with **Retry same job**. Check My jobs before starting a new upload after reloading. Accepted means handed to CUPS; use **Check status** for a fresh CUPS reading. Unknown means the handoff cannot be confirmed: check the printer before reprinting. Job counts include uncertain handoffs and cancellations.

Admins can inspect and cancel jobs under All jobs and manage grants, enabled status, quotas and administrator roles under Users. The last enabled administrator cannot be removed. The SQLite audit table records committed admin changes. Jobs use opaque IDs in CUPS; the original filename stays in the napplet. Staged bytes are removed on handoff or expiry; application metadata is retained locally.

## Verify

```sh
pnpm verify
pnpm test:conformance
pnpm test:cups  # Linux, CUPS 2.x + python3-cups: creates its own paused null queue and Unix socket
napplet deploy --dry-run --format current --no-zapstore
```

The server tests use an in-memory MCP transport, independently signed user proofs and a fake CUPS adapter. They never print to a physical queue. The compiled applet uses shell APIs only. Developer skills: `npx skills add napplet/napplet`.
