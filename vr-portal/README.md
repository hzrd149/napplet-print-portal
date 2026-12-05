# Print Portal VR

A cyberpunk WebXR client for the print server. It talks to `server/` over ContextVM, like the napplet does, but runs as a standalone web app on a Meta Quest, a SteamVR headset, a phone or a desktop.

You stand on a glowing platform in a synthwave void. Staged documents float as holographic shards on your left. You drop one into the printer's intake slot, set it up on the settings panel, and hit the big PRINT button. The printed page slides out, and the job rides a conveyor belt as a status card. To cancel a running job, throw its card into the shredder. A finished job thrown in is archived instead.

## Run it

```bash
bun run dev:vr                      # http://localhost:5180
VR_HTTPS=1 bun run dev:vr -- --host # HTTPS on the LAN, for a headset
bun run build:vr                    # static site in vr-portal/dist/ (relative paths; host it anywhere)
```

WebXR only works in a secure context, so a headset needs HTTPS (or `localhost` through `adb reverse`). With `VR_HTTPS=1`, Vite serves a self-signed certificate. Accept it once in the headset browser.

Publish it as an nsite named `print-vr` (configured in `.nsite/config.json`) with `bun run deploy:vr`. Signing goes through the user's nsyte bunker, so the user has to approve it, and `bun run --cwd vr-portal deploy:dry` previews the deploy. The deploy passes `--skip-secrets-scan` on purpose: in the built bundle, nsyte's scan flags the bunker:// help text, secp256k1 constants and minified token identifiers as secrets.

Every push to `master` that touches the VR portal or the shared modules also publishes it to GitHub Pages at https://hzrd149.github.io/napplet-print-portal/ (`.github/workflows/pages.yml`), after its tests and type-check pass.

`?server=nprofile1…` fills in the server address. With a saved identity, it also connects right away.

## Flow

1. **Identity.** Sign in with any signer, through applesauce accounts. The account is remembered in `localStorage`.
   - **Signer app**: a `nostrconnect://` QR through `wss://bucket.coracle.social`. Scan it with Amber or another phone signer; this suits a headset best.
   - **Bunker**: paste a `bunker://` URL. On a headset whose browser exposes the cameras, you can also scan one. A NIP-05 address (`name@domain`) works too, for signers that answer as the user's own key (Amber, nsecbunker). The portal reads the key from the domain's `nostr.json`, along with any signer relays under `nip46`. A domain that names none gets `wss://relay.nsec.app`, `wss://bucket.coracle.social` and its NIP-05 `relays` instead (`src/nip05.ts`).
   - **Extension**: a NIP-07 extension.
   - **Private key**: an nsec stored in the browser, or a newly generated identity.
2. **Uplink.** Paste the server nprofile. The portal opens a CVM connection with a throwaway session key. The user's signer signs exactly one event, the kind-21316 login proof. When the server forgets the session (after an hour, or a restart), the portal signs in again on its own.
3. **Payload.** Drop files, or pick several at once. Desktop browsers can also pick a whole folder: the first 12 printable files are staged, and hidden files and anything else are skipped. Android-based browsers (Quest Browser, phones) only offer multi-select. In the station, **+ LOAD FILE** opens the picker again.
4. **Jack in.** Press **ENTER VR**, or **ENTER 3D** to stay on a desktop or phone.

Documents up to 2 MiB are uploaded in 12 KiB chunks over CVM. Larger ones are encrypted with AES-256-GCM and uploaded through `blossom-client-sdk` to the user's BUD-03 Blossom servers (kind 10063), falling back to `blossom.primal.net`. The print server gets the key over the encrypted CVM channel. The server's `max_blob_bytes` caps the size.

## Controls

| Device | Point | Click / press | Grab and carry | Other |
|---|---|---|---|---|
| Quest / SteamVR controllers | laser from each controller | trigger | trigger or grip | thumbstick ↕ pushes or pulls a held item; ← → snap-turns 30° |
| Hand tracking | ray from the hand | pinch | pinch and hold | |
| Desktop | mouse | click | drag; the wheel sets the distance | drag empty space to look; arrow keys look; `P` prints; `Esc` opens the terminal |
| Phone | touch | tap | drag | drag empty space to look |

Clicking a shard loads it into the printer, or takes it back out. Clicking a job card shows its details, with REFRESH and CANCEL JOB.

## Layout

- `src/main.ts`: the 2D boot terminal (sign-in, connection, staging) and the launch into 3D or VR.
- `src/cvm.ts`: `PrintClient` covers the print portal tools, the login proof, the resumable chunked upload, and signing in again.
- `src/session.ts`: state and actions after sign-in (printers, staged documents, the loaded document, settings, jobs, polling), with no three.js. `src/options.ts` turns queue capabilities into setting rows.
- `src/nostr.ts`: the applesauce relay pool, event store, loaders, account manager, profile and Blossom server lookups. `src/blossom.ts` handles the encrypted upload. `src/scanner.ts` is the bunker QR camera scanner.
- `src/audio.ts`: a WebAudio synthwave loop and effects, all synthesized, with a remembered mute.
- `src/scene/`:
  - `world.ts`: renderer, XR session, bloom (outside XR only) and camera rig.
  - `environment.ts`: sky, striped sun, grid, mountains and motes.
  - `input.ts`: one pointer model for mouse, touch, controllers and hands, with grab and drop zones.
  - `panel.ts`: canvas holo panels with hit regions.
  - The station's objects are in `printer.ts`, `tray.ts`, `conveyor.ts`, `shredder.ts` and `panels.ts`.
  - `station.ts` wires them to the session.

Shared protocol code comes from `../napplet/src/` (`protocol.ts`, `address.ts`, `blob.ts`, `formats.ts`, `print-options.ts`, `recent.ts`, `pdf.ts`), as it does for the server.

## Tests

`bun run test:vr` runs:
- `PrintClient` against the real server tools over an in-memory MCP link with a fake CUPS. It covers sign-in, chunked upload with resume, retry without reprinting, cancel and automatic re-login.
- The session state machine.
- The settings rows.
- The bunker scan parser and the NIP-05 bunker lookup.

The scene has no automated tests. Dev builds expose `window.portal.session()` and `window.portal.world()` for browser automation.
