# napplet-print-portal

A Svelte 5 print napplet (`napplet/src/`) and a Bun/SQLite print service (`server/`), organized as two Bun workspaces. All remote operations use encrypted ContextVM tools. The service connects outbound to relays and uses a local CUPS Unix socket. It does not serve HTTP or announce itself publicly.

## Run a server

On Linux install Bun 1.4.5 and a local CUPS scheduler. Configure a working CUPS queue first (`lpstat -p`). Run the service as an unprivileged account allowed to submit, inspect and cancel its own CUPS jobs. Set local CUPS sharing and document retention to match your privacy policy. This project does not change the system CUPS configuration.

```sh
bun install --frozen-lockfile
bun run cli printers
bun run cli serve npub1... --printers office
```

Replace the placeholders with your own Nostr public key and configured queue name(s). `bun run cli --help` lists the commands; `pubkey` prints the server address. For watch mode, use `PRINTERS=office bun run dev:server npub1...`. The positional key takes precedence over `OWNER` and the legacy `FIRST_ADMIN`. The owner is read on every start and never stored, so every start needs it. To hand the server to someone else, restart it with their key: their account is created, or enabled and made an admin, and the previous owner keeps their account as it was, without owner rights. `PRINTERS` is a comma-separated allowlist. `RELAYS` optionally selects the comma-separated relay URLs the server talks CVM over (the older name `RELAY` still works); `DATA_DIR` sets the private database/key directory (default `server/.data/`). `PRINT_NSEC` optionally supplies the server key (an nsec or hex secret) directly, and `PRINT_NSEC_FILE` from a protected file; set at most one. Either replaces the generated `server.key`; `CUPS_SOCKET` defaults to `/run/cups/cups.sock`. `MAX_BLOB_MIB` (or `--max-blob-mib`) sets the largest document the server downloads as an encrypted blob, default 50; `0` turns downloads off and limits files to 2 MiB. Downloads use HTTPS only and never reach loopback or private addresses. The server logs its activity to the terminal: logins, every request and each refusal, each job's handoff to CUPS with the reason for a rejection or unconfirmed handoff, status changes with CUPS's reasons, and CUPS lookups that failed. The ContextVM SDK adds its own JSON lines. Run one process per data directory. Back up the database and key securely when stopped. Do not expose CUPS to the internet.

### Run with Docker

The image bundles its own CUPS scheduler, reachable only through a Unix socket inside the container, and creates one driverless (IPP Everywhere) queue for each network printer you name. GitHub Actions builds it for `linux/amd64` and `linux/arm64` and publishes it to GHCR. On the machine that will run it:

```sh
curl -O https://raw.githubusercontent.com/hzrd149/napplet-print-portal/master/compose.yaml   # or use this checkout
OWNER=npub1... CUPS_PRINTERS=office=ipp://192.168.1.50/ipp/print docker compose up -d
docker compose logs print-portal | grep 'Print server:'   # the nprofile to share
docker compose run --rm print-portal link                 # a Kehto Paja link that opens the napplet on it
```

`CUPS_PRINTERS` is a comma-separated list of `name=uri` pairs. Each URI is the printer's IPP address (`ipp://` or `ipps://`, usually ending in `/ipp/print`); the printer must be on when the container starts, because CUPS asks it for its formats and options. If a printer does not answer after five tries the container starts without that queue and logs why; restart it once the printer is on. `PRINTERS` defaults to the queue names. Docker's bridge network reaches printers by IP address or DNS name; `.local` (mDNS) names need `network_mode: host`. `OWNER` is read on every start. The `data` volume holds the database and `server.key`, the server's identity: keep it and back it up, or users must be sent a new address. To give the container a fixed identity instead, set `PRINT_NSEC` to the server's nsec (or hex secret); the container then never writes `server.key`. Anyone who can read the container's environment (`docker inspect`) can read that key, so keep the `.env` file private. `RELAYS` and `MAX_BLOB_MIB` work as above. `docker compose run --rm print-portal <command>` runs any CLI command (`pubkey`, `printers`, `link`). The container publishes no ports; it needs outbound access to the relays, the printers and, for large documents, HTTPS file hosts. Set `PRINT_PORTAL_IMAGE` to use another image, or run `docker compose up -d --build` to build this checkout.

#### Use the host's CUPS instead

If the machine already runs CUPS with working queues (`lpstat -p`), the container can print through it instead of running its own. Mount the host's CUPS socket directory and name the queues to offer; leave `CUPS_PRINTERS` unset, so no CUPS starts in the container.

```sh
lpstat -p                                        # the host's queue names
```

In `compose.yaml`, uncomment the `/run/cups` volume:

```yaml
    volumes:
      - data:/data
      - /run/cups:/run/cups:ro
```

Then start it with your queue names:

```sh
OWNER=npub1... PRINTERS=office docker compose up -d
docker compose run --rm print-portal printers    # should list the host's queues
```

Mount the directory, not `cups.sock` itself: CUPS recreates the socket when it restarts, and a mounted file would keep pointing at the old one. Read-only is enough. The socket is usually world-writable (`srw-rw-rw-`), so the container's `bun` user (uid 1000) can use it; if your distribution restricts it, check `ls -l /run/cups/cups.sock`. The server submits as the user `bun` and cancels only the jobs it submitted, which the default CUPS policy allows. If the socket lives elsewhere, mount that directory and set `CUPS_SOCKET` to the socket's path inside the container. The container's startup log says "CUPS is not reachable" when the mount is missing, and names any `PRINTERS` queue the host does not have. With host CUPS, its configuration (drivers, filters, sharing, job retention) is yours to manage. Jobs are converted by the host's filters, not the image's: make sure the host has CUPS's `pstops` filter (Debian and Ubuntu: `cups-core-drivers`, installed with the `cups` package), or PostScript jobs, and PDF jobs to PostScript queues, stop with filter errors.

### CVM signing key and relays

Pass the same options to `serve` and `pubkey` to run the service and print its invitation address:

```sh
bun run cli serve npub1... --printers office --key-file /run/secrets/print.nsec --relays wss://relay.example.org
bun run cli pubkey --key-file /run/secrets/print.nsec --relays wss://relay.example.org
```

`--key-file` reads an nsec or hex secret without modifying the file. `--cvm-key` accepts the secret directly, but puts it in the command line. Either overrides `PRINT_NSEC` and `PRINT_NSEC_FILE`; `--relays` takes a comma-separated list and overrides `RELAYS`. These options apply to that invocation. The signing key identifies the service; the positional owner key identifies the person who manages access.

Share the printed nprofile directly with invited users. The server subscribes for encrypted requests without publishing a service announcement, profile, or relay list. Knowing the address alone does not grant print access.

## Use the napplet

Run `bun run dev` for a Paja preview or load the built `napplet/dist/index.html` in a compatible shell. Paste the **server nprofile** printed on startup. Sign in with your shell's Nostr user. The shell needs `identity`, `outbox` and `cvm`; `fs`, `theme`, `storage`, `common` and `intent` are optional. With `fs`, Browse opens the shell's file picker; without it, the napplet falls back to a plain browser file input. With `storage`, the napplet remembers the last five servers each account signed in to, and the printer last used on each, so you can reconnect from the list. With `common`, it shows profile names instead of abbreviated keys for job owners, accounts and the signed-in user. Login publishes a short-lived signed challenge to the server's relays and sends it over CVM; the proof contains no document information. Each session lasts one hour. There is no reusable print password.

As owner, open Accounts, add a user's npub, select their queues, and set their maximum jobs per UTC day. Edit your own account to grant yourself printing. Users choose a file (up to 2 MiB, or larger when the server and shell allow it; see below), check the preview, choose a queue and press Print. PDFs are previewed page by page with pdf.js, running inside the napplet; JPEG, PNG and GIF images are shown directly. TIFF, PostScript and plain text files print without a preview. The server identifies each file from its bytes and offers a format on a queue only when CUPS lists it in that queue's `document-format-supported`; PDF is always offered. The Print tab warns, and keeps Print disabled, when the chosen queue cannot take the file or the file is larger than the server or shell allows. Under the preview, choose copies, paper, sides, color and scaling; More settings adds orientation, pages per sheet, page ranges and borderless. Only values the queue reports are offered, and the server checks them again. Transfers use 12 KiB chunks, digest verification and 15-minute upload expiry. Files over 2 MiB are encrypted in the napplet (AES-256-GCM, a fresh key per file) and uploaded through the shell's NAP-UPLOAD to its file host, such as a Blossom server; the server downloads the ciphertext over HTTPS, checks its hash, decrypts it and prints it. The file host only ever sees ciphertext; the key travels inside the encrypted ContextVM channel. This needs a shell that offers NAP-UPLOAD and a server with downloads on. Retry a lost submit response with **Retry same job**. Check My jobs before starting a new upload after reloading. Accepted means handed to CUPS; use **Check status** for a fresh CUPS reading. Unknown means the handoff cannot be confirmed: check the printer before reprinting. Uncertain handoffs and cancellations count toward the daily quota; confirmed CUPS rejections do not.

Admins can inspect and cancel jobs under All jobs. On the Printers tab they see each queue's unfinished and daily jobs, and grant or revoke an existing account's access to that queue; only the owner can change the owner's own grants. Refresh checks CUPS for jobs that have finished. If CUPS is unavailable or has purged a job from its history, its last known status is retained. Only the owner can add or remove accounts, set quotas, or promote and demote admins. The owner cannot be disabled, removed or demoted. Removing a user revokes their sessions and drops pending uploads; job and audit history is retained. The SQLite audit table records committed admin changes. Jobs use opaque IDs in CUPS; the original filename stays in the napplet. Staged bytes are removed on handoff or expiry; application metadata is retained locally.

### Open the napplet on a server with NAP-INTENT

The napplet handles the `print` archetype through the convention `napplet:print/open`, with one parameter, `server` (an nprofile or 64-hex pubkey). When it receives that intent, it fills in the server address and signs in. If it is already signed in to another server, it signs out first. If it is busy, it only reports the request.

The server travels only as a text query parameter in the convention URI; no part of the intent uses JSON. Another napplet can open it directly:

```ts
await intent.open('napplet:print/open?server=nprofile1…');
```

Admins can also share from the napplet: on the Printers tab, **Share…** opens a dialog with the NAP-INTENT URI and a public Kehto Paja link (`https://kehto.github.io/web/paja/`) for the connected server. Each can be selected or copied. If the host blocks the clipboard, Copy selects the text for a manual copy. The link names the published napplet (`NAPPLET_NADDR` in `napplet/src/intent.ts`).

To print the same Paja link from the server, run:

```bash
bun run cli link
```

It prints `https://kehto.github.io/web/paja/?intent=napplet%3Aprint%2Fopen%3Fserver%3Dnprofile1…&naddr=naddr1…`. Pass `--napplet <naddr|nevent>` to open a different build. Use `--paja <url>` to point at another Paja runtime, for example a local `http://127.0.0.1:5197/`. The command takes the same `--key-file` and `--relays` options as `pubkey`.

## Use the VR portal

`vr-portal/` is a cyberpunk WebXR client for the same server, for a Meta Quest, a SteamVR headset, a phone or a desktop. Run `bun run dev:vr` (or `VR_HTTPS=1 bun run dev:vr -- --host` to reach it from a headset on the LAN), sign in with a signer app QR, a bunker, an extension or a key, paste the server nprofile, stage documents, and press **ENTER VR** or **ENTER 3D**. In the station, drop a document shard into the printer, press PRINT, and throw job cards into the shredder to cancel them. `bun run build:vr` writes a static site to `vr-portal/dist/`. See [`vr-portal/README.md`](vr-portal/README.md).

## Integrate

Other napplets, clients and servers can speak the same protocol: [`specs/cvm-print-portal.md`](specs/cvm-print-portal.md) specifies every CVM tool, its arguments, results, errors and access level, plus the login proof and the upload flow.

## Verify

```sh
bun run verify
bun run test:conformance
bun run test:cups  # Linux, CUPS 2.x tools on PATH: creates its own paused null queue and Unix socket
bun run deploy --dry-run
```

`bun run deploy` builds the napplet and runs the pinned napplet CLI. On first use it downloads the release binary from GitHub, verifies its SHA-256 checksum and caches it under `napplet/node_modules/.cache/napplet`. It passes `--format current --no-zapstore` unless you give `--format` or `--zapstore` yourself; `bun run deploy --zapstore` also publishes the Zapstore listing configured under `zapstore:` in `napplet/.napplet/config.yaml`. That file holds the publishing relays (the publisher's kind 10002 write relays), Blossom servers (kind 10063), title, description and discovery topics. Omit `--dry-run` to sign and publish; signing is interactive.

The server tests use an in-memory MCP transport, independently signed user proofs and a fake CUPS adapter. They never print to a physical queue. The compiled applet uses shell APIs only. Developer skills: `bunx --bun skills add napplet/napplet`.
