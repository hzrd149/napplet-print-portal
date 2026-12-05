// The boot terminal: sign in with any Nostr signer, connect to a print server
// over ContextVM, stage documents, then jack in to the 3D station (in a
// headset, or with mouse and touch on a desktop or phone).
import '@fontsource/orbitron/700.css';
import '@fontsource/orbitron/900.css';
import '@fontsource/share-tech-mono/400.css';
import './styles.css';
import qrcode from 'qrcode-generator';
import { nip19 } from 'nostr-tools';
import { parseServerAddress } from '../../napplet/src/address.js';
import { parseRecent, remember, type RecentServer } from '../../napplet/src/recent.js';
import { Audio } from './audio.js';
import { uploadEncrypted } from './blossom.js';
import { connectNostr, PrintClient, type LoginStep } from './cvm.js';
import { ACCEPT, folderPickSupported, makeThumb, MAX_STAGED, mib, printableName, readDocument, type StagedDoc } from './documents.js';
import {
  accounts,
  activeSigner,
  blossomServers,
  generateAccount,
  loadProfile,
  loginBunker,
  loginNip05,
  loginExtension,
  loginPrivateKey,
  restoreAccounts,
  signOut,
  startNostrConnect,
  type Profile,
} from './nostr.js';
import { cameraAvailable, parseBunkerScan, startScanner, type Scanner } from './scanner.js';
import { errorText, Session } from './session.js';
import type { World } from './scene/world.js';

type Tab = 'qr' | 'bunker' | 'extension' | 'key';
type Tone = 'info' | 'ok' | 'error';

const RECENT_KEY = 'vr-portal:recent-servers';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const shortKey = (pubkey: string) => {
  const npub = nip19.npubEncode(pubkey);
  return `${npub.slice(0, 14)}…${npub.slice(-6)}`;
};

const boot = $('boot');
const fileInput = $<HTMLInputElement>('file');
fileInput.accept = ACCEPT;
const folderInput = $<HTMLInputElement>('folder');
const canPickFolder = folderPickSupported();
const audio = new Audio();

const state = {
  tab: (window.nostr ? 'extension' : 'qr') as Tab,
  qr: null as { uri: string; cancel(): void } | null,
  scan: null as Scanner<string> | null,
  identity: { text: '', tone: 'info' as Tone },
  uplink: { text: '', tone: 'info' as Tone },
  files: { text: '', tone: 'info' as Tone },
  busy: false,
  address: new URLSearchParams(location.search).get('server') ?? '',
  recent: parseRecent(localStorage.getItem(RECENT_KEY)),
  profile: null as Profile | null,
  pending: [] as StagedDoc[],
  vr: false,
};
if (!state.address && state.recent[0]) state.address = state.recent[0].address;

let session: Session | null = null;
let client: PrintClient | null = null;
let world: World | null = null;
let inWorld = false;

restoreAccounts();
void import('./scene/world.js').then(async ({ vrSupported }) => {
  state.vr = await vrSupported();
  render();
});
accounts.active$.subscribe((account) => {
  state.profile = null;
  if (account) void loadProfile(account.pubkey).then((p) => {
    if (accounts.active?.pubkey === account.pubkey) {
      state.profile = p;
      render();
    }
  });
  render();
});

function status(s: { text: string; tone: Tone }) {
  return `<p class="status ${s.tone}" role="status">${esc(s.text)}</p>`;
}

function render() {
  const account = accounts.active;
  const connected = !!session;
  const docs = session ? session.docs : state.pending;
  boot.innerHTML = `
    <h1 class="logo">PRINT//PORTAL<small>NEURAL PRINT UPLINK · VR</small></h1>

    <section class="card ${account ? 'done' : ''}">
      <h2><b>01</b>IDENTITY</h2>
      ${account ? identityCard(account.pubkey, account.type) : loginForms()}
      ${status(state.identity)}
    </section>

    <section class="card ${connected ? 'done' : ''}">
      <h2><b>02</b>UPLINK</h2>
      ${
        connected
          ? `<div class="who"><div><div class="name">ACCESS GRANTED</div>
               <div class="key">${esc(session!.printers.length ? `${session!.printers.length} queue${session!.printers.length === 1 ? '' : 's'}: ${session!.printers.join(', ')}` : 'No printer queues granted yet')}</div></div>
               <button id="disconnect" class="danger" type="button">DISCONNECT</button></div>`
          : `<div class="row">
               <input id="address" type="text" placeholder="Print server nprofile…" autocomplete="off" spellcheck="false" value="${esc(state.address)}" ${state.busy ? 'disabled' : ''} />
               <button id="connect" class="hot" type="button" ${!account || state.busy ? 'disabled' : ''}>CONNECT</button>
             </div>
             ${state.recent.length ? `<div class="chips">${state.recent.map((r, i) => `<button type="button" data-recent="${i}" title="${esc(r.address)}">${esc(shortKey(r.pubkey))}${r.printer ? ` · ${esc(r.printer)}` : ''}</button>`).join('')}</div>` : ''}
             <p class="note">Ask the printer's owner for the server nprofile (<code>bun run cli pubkey</code>). ${account ? '' : 'Sign in first.'}</p>`
      }
      ${status(state.uplink)}
    </section>

    <section class="card">
      <h2><b>03</b>PAYLOAD</h2>
      <div class="drop" id="pick" role="button" tabindex="0">Drop documents here or tap to choose · PDF, images, PostScript, text</div>
      ${canPickFolder ? `<div class="row" style="margin-top:10px"><button id="pick-folder" type="button">CHOOSE FOLDER</button><span class="note" style="margin:0">Stages the first ${MAX_STAGED} printable files in it.</span></div>` : ''}
      ${docs.length ? `<ul class="files">${docs.map((d) => `<li><span>${esc(d.name)}<small>${esc(d.format.label)} · ${mib(d.bytes.length)}</small></span><button class="ghost danger" type="button" data-remove="${d.id}" aria-label="Remove ${esc(d.name)}">✕</button></li>`).join('')}</ul>` : ''}
      ${status(state.files)}
    </section>

    <section class="launch row">
      ${state.vr ? `<button id="enter-vr" class="big hot" type="button" ${connected ? '' : 'disabled'}>ENTER VR</button>` : ''}
      <button id="enter-3d" class="big go" type="button" ${connected ? '' : 'disabled'}>${inWorld ? 'RETURN TO STATION' : state.vr ? 'ENTER 3D' : 'JACK IN'}</button>
    </section>
  `;
  bind();
}

function identityCard(pubkey: string, type: string) {
  const name = state.profile?.name ?? 'Resolving profile…';
  const picture = state.profile?.picture?.startsWith('https://') ? state.profile.picture : '';
  const kind = { extension: 'extension', 'nostr-connect': 'remote signer', nsec: 'local key' }[type] ?? type;
  return `<div class="who">
      ${picture ? `<img src="${esc(picture)}" alt="" referrerpolicy="no-referrer" />` : `<span class="avatar">${esc(name.slice(0, 1).toUpperCase())}</span>`}
      <div><div class="name">${esc(name)}</div><div class="key">${esc(nip19.npubEncode(pubkey))} · ${esc(kind)}</div></div>
      <button id="signout" class="danger" type="button" ${session ? 'disabled' : ''}>SIGN OUT</button>
    </div>`;
}

function loginForms() {
  const tab = (id: Tab, label: string) => `<button type="button" data-tab="${id}" aria-pressed="${state.tab === id}">${label}</button>`;
  let body = '';
  if (state.tab === 'qr') {
    body = state.qr
      ? `<div class="qr"><div class="code">${qrSvg(state.qr.uri)}</div>
           <a class="note" href="${esc(state.qr.uri)}">Open in a signer app on this device</a>
           <p class="note">Scan with Amber, Primal or another NIP-46 signer. Waiting…</p>
           <button id="qr-cancel" type="button">CANCEL</button></div>`
      : `<button id="qr-start" class="hot" type="button">SHOW CONNECT QR</button>
         <p class="note">Best for a headset: scan the code with the signer app on your phone. Your key never enters the browser.${cameraAvailable() ? ' Or, under BUNKER, let the headset scan a bunker:// code from your phone.' : ''}</p>`;
  } else if (state.tab === 'bunker') {
    const scan = !cameraAvailable()
      ? ''
      : state.scan
        ? `<div class="scan"><div id="scan-slot" class="viewfinder"></div>
             <p class="note">Hold your phone's bunker:// QR code in front of the headset, about an arm's length away. Scanning…</p>
             <button id="scan-cancel" type="button">CANCEL</button></div>`
        : `<button id="scan-start" class="hot scan-start" type="button">SCAN BUNKER QR WITH CAMERA</button>
           <p class="note">Create a bunker:// link in your phone's signer app (Amber, nsec.app, …) and show its QR code to the headset's cameras. Your key stays on the phone.</p>`;
    body = `${scan}<div class="row ${scan ? 'or' : ''}"><input id="bunker" type="text" placeholder="bunker://… or name@domain" autocomplete="off" spellcheck="false" />
            <button id="bunker-go" class="hot" type="button">LINK</button></div>
            <p class="note">A NIP-05 address works too when your signer (Amber, nsecbunker) answers as your own key: the portal looks up your key and signer relays on your domain, then asks the signer to approve.</p>`;
  } else if (state.tab === 'extension') {
    body = `<button id="ext-go" class="hot" type="button" ${window.nostr ? '' : 'disabled'}>USE BROWSER EXTENSION</button>
            <p class="note">${window.nostr ? 'Alby, nos2x and other NIP-07 extensions.' : 'No NIP-07 extension detected in this browser.'}</p>`;
  } else {
    body = `<div class="row"><input id="nsec" type="password" placeholder="nsec1… or hex key" autocomplete="off" />
            <button id="nsec-go" class="hot" type="button">USE KEY</button></div>
            <p class="note">The key is stored in this browser's local storage. <button id="generate" class="ghost" type="button">GENERATE A NEW IDENTITY</button><br/>A new identity cannot print until the server owner adds its npub.</p>`;
  }
  return `<div class="tabs">${tab('qr', 'SIGNER APP')}${tab('bunker', 'BUNKER')}${tab('extension', 'EXTENSION')}${tab('key', 'PRIVATE KEY')}</div>${body}`;
}

function qrSvg(text: string) {
  const qr = qrcode(0, 'L');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function on(id: string, fn: () => void | Promise<void>) {
  const el = document.getElementById(id);
  el?.addEventListener('click', () => void fn());
}

function onEnter(id: string, fn: () => void) {
  document.getElementById(id)?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') fn();
  });
}

function bind() {
  boot.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) =>
    b.addEventListener('click', () => {
      state.qr?.cancel();
      state.qr = null;
      stopScan();
      state.tab = b.dataset.tab as Tab;
      render();
    }),
  );
  boot.querySelectorAll<HTMLButtonElement>('[data-recent]').forEach((b) =>
    b.addEventListener('click', () => {
      state.address = state.recent[Number(b.dataset.recent)].address;
      void connect();
    }),
  );
  boot.querySelectorAll<HTMLButtonElement>('[data-remove]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = b.dataset.remove!;
      if (session) session.shredDoc(id);
      else state.pending = state.pending.filter((d) => d.id !== id);
      render();
    }),
  );
  $<HTMLInputElement>('address')?.addEventListener('input', (e) => (state.address = (e.target as HTMLInputElement).value));
  onEnter('address', () => void connect());
  on('connect', connect);
  on('disconnect', disconnect);
  on('signout', () => {
    signOut();
    state.identity = { text: 'Signed out', tone: 'info' };
  });
  on('qr-start', startQr);
  on('qr-cancel', () => {
    state.qr?.cancel();
    state.qr = null;
    render();
  });
  // Read inputs before identify() re-renders them away.
  const bunker = () => {
    const uri = $<HTMLInputElement>('bunker').value.trim();
    if (/^bunker:\/\//i.test(uri)) return void identify(() => loginBunker(uri), 'Contacting the bunker…');
    void identify(
      () =>
        loginNip05(uri, (relays, guessed) => {
          state.identity = {
            text: `Found ${uri}. Approve the connection in your signer app (${guessed ? 'no signer relays published; trying ' : 'via '}${relays.join(', ')})…`,
            tone: 'info',
          };
          render();
        }),
      `Looking up ${uri}…`,
    );
  };
  on('bunker-go', bunker);
  on('scan-start', startScan);
  on('scan-cancel', () => {
    stopScan();
    state.identity = { text: '', tone: 'info' };
    render();
  });
  // render() rebuilds the card, so put the one live preview back in its slot.
  if (state.scan) $('scan-slot')?.append(state.scan.video);
  onEnter('bunker', bunker);
  on('ext-go', () => identify(loginExtension, 'Waiting for the extension…'));
  const nsec = () => {
    const key = $<HTMLInputElement>('nsec').value;
    void identify(async () => loginPrivateKey(key));
  };
  on('nsec-go', nsec);
  onEnter('nsec', nsec);
  on('generate', () => identify(async () => generateAccount()));
  const pick = document.getElementById('pick');
  pick?.addEventListener('click', () => fileInput.click());
  pick?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') fileInput.click();
  });
  on('pick-folder', () => folderInput.click());
  on('enter-vr', () => launch(true));
  on('enter-3d', () => launch(false));
}

async function identify(fn: () => Promise<unknown>, waiting = '') {
  state.identity = { text: waiting, tone: 'info' };
  render();
  try {
    await fn();
    audio.start();
    audio.play('boot');
    state.identity = { text: 'Identity verified', tone: 'ok' };
  } catch (e) {
    state.identity = { text: errorText(e), tone: 'error' };
  }
  render();
}

function startQr() {
  const pending = startNostrConnect();
  state.qr = pending;
  render();
  const timeout = setTimeout(() => pending.cancel(), 180_000);
  pending.done
    .then(() => {
      audio.start();
      audio.play('boot');
      state.identity = { text: 'Signer linked', tone: 'ok' };
    })
    .catch((e) => {
      if (state.qr === pending) state.identity = { text: /abort/i.test(errorText(e)) ? 'Connection timed out' : errorText(e), tone: 'error' };
    })
    .finally(() => {
      clearTimeout(timeout);
      if (state.qr === pending) state.qr = null;
      render();
    });
}

function stopScan() {
  state.scan?.stop();
  state.scan = null;
}

function startScan() {
  stopScan();
  const scan = startScanner(parseBunkerScan, (e) => {
    state.identity = { text: errorText(e), tone: 'error' };
    render();
  });
  state.scan = scan;
  state.identity = { text: 'Starting the camera…', tone: 'info' };
  render();
  scan.result.then(
    (uri) => {
      if (state.scan !== scan) return;
      state.scan = null;
      audio.start();
      audio.play('load');
      void identify(() => loginBunker(uri), 'Bunker code read. Contacting the bunker…');
    },
    (e) => {
      if (state.scan !== scan) return;
      state.scan = null;
      state.identity = { text: errorText(e), tone: 'error' };
      render();
    },
  );
  scan.video.addEventListener('playing', () => {
    if (state.scan === scan && state.identity.text === 'Starting the camera…') {
      state.identity = { text: '', tone: 'info' };
      render();
    }
  }, { once: true });
}

const STEP_TEXT: Record<LoginStep | 'load', string> = {
  contact: 'Contacting the print server over Nostr…',
  sign: 'Approve the login in your signer…',
  verify: 'Verifying identity…',
  load: 'Loading printers and jobs…',
};

async function connect() {
  const account = accounts.active;
  if (!account || state.busy) return;
  state.busy = true;
  let link: Awaited<ReturnType<typeof connectNostr>> | undefined;
  try {
    const server = parseServerAddress(state.address.replace(/^nostr:/i, ''));
    state.uplink = { text: STEP_TEXT.contact, tone: 'info' };
    render();
    link = await connectNostr(server);
    const c = new PrintClient(server, link, activeSigner());
    await c.login((step) => {
      state.uplink = { text: STEP_TEXT[step], tone: 'info' };
      render();
    });
    state.uplink = { text: STEP_TEXT.load, tone: 'info' };
    render();
    const user = account.pubkey;
    const s = new Session({
      client: c,
      uploadBlob: async (doc, onProgress) =>
        uploadEncrypted(doc.bytes, user, await blossomServers(user), accounts.active!, onProgress),
    });
    const previous = state.recent.find((r) => r.pubkey === server.pubkey);
    await s.start(previous?.printer);
    s.addDocs(state.pending);
    state.pending = [];
    client = c;
    session = s;
    s.onChange(() => {
      if (s.printer) keepRecent(remember(state.recent, state.address, Date.now(), s.printer));
      if (!boot.hidden) render();
    });
    keepRecent(remember(state.recent, state.address, Date.now(), s.printer));
    state.uplink = { text: `Signed in as ${s.account.owner ? 'owner' : s.account.admin ? 'admin' : 'user'}`, tone: 'ok' };
    audio.start();
    audio.play('success');
    void prepareWorld();
  } catch (e) {
    await link?.close().catch(() => {});
    state.uplink = { text: errorText(e), tone: 'error' };
    audio.play('error');
  } finally {
    state.busy = false;
    render();
  }
}

function keepRecent(list: RecentServer[]) {
  state.recent = list;
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

async function disconnect() {
  if (inWorld && world?.renderer.xr.isPresenting) await world.exitVR();
  // The station belongs to this session; a fresh page is the cleanest reset.
  await client?.logout().catch(() => {});
  location.reload();
}

// Files: the boot drop zone, the in-world LOAD FILE button and drag-and-drop anywhere.
fileInput.addEventListener('change', () => {
  const files = [...(fileInput.files ?? [])];
  fileInput.value = '';
  void stage(files);
});
folderInput.addEventListener('change', () => {
  const all = [...(folderInput.files ?? [])];
  folderInput.value = '';
  // Skip hidden files and anything the printer cannot take, in a stable order.
  const files = all.filter((f) => printableName(f.name) && !f.webkitRelativePath.split('/').some((part) => part.startsWith('.')));
  files.sort((a, b) => a.webkitRelativePath.localeCompare(b.webkitRelativePath));
  if (!files.length) {
    state.files = { text: `No printable files in that folder (${all.length} skipped)`, tone: 'error' };
    if (!boot.hidden) render();
    return;
  }
  const extra = files.length - MAX_STAGED;
  void stage(files.slice(0, MAX_STAGED)).then(() => {
    if (extra > 0) {
      state.files = { text: `Staged the first ${MAX_STAGED}; ${extra} more printable files left in the folder`, tone: 'info' };
      if (!boot.hidden) render();
    }
  });
});
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  $('dropping').hidden = false;
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) $('dropping').hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('dropping').hidden = true;
  void stage([...(e.dataTransfer?.files ?? [])]);
});

async function stage(files: File[]) {
  if (!files.length) return;
  const docs: StagedDoc[] = [];
  const problems: string[] = [];
  for (const file of files.slice(0, MAX_STAGED)) {
    try {
      const doc = await readDocument(file);
      doc.thumb = await makeThumb(doc);
      docs.push(doc);
    } catch (e) {
      problems.push(errorText(e));
    }
  }
  if (session) {
    session.addDocs(docs);
    if (docs.length) session.say(`${docs.length} document${docs.length === 1 ? '' : 's'} staged`, 'ok');
    if (problems.length) session.say(problems[0], 'error');
  } else {
    state.pending = [...state.pending, ...docs.filter((d) => !state.pending.some((p) => p.digest === d.digest))].slice(-MAX_STAGED);
  }
  state.files = problems.length ? { text: problems.join(' · '), tone: 'error' } : { text: docs.length ? `${docs.length} staged` : '', tone: 'ok' };
  audio.play(problems.length ? 'error' : 'load');
  if (!boot.hidden) render();
}

// The 3D world is built right after sign in, behind the terminal, so ENTER VR
// can request the XR session within the click's user activation.
let preparing: Promise<void> | null = null;
function prepareWorld() {
  return (preparing ??= (async () => {
    await Promise.all([document.fonts.load("700 20px 'Orbitron'"), document.fonts.load("900 20px 'Orbitron'"), document.fonts.load("20px 'Share Tech Mono'")]);
    const [{ createWorld }, { buildStation }] = await Promise.all([import('./scene/world.js'), import('./scene/station.js')]);
    const w = createWorld($('world'));
    world = w;
    buildStation(w, session!, {
      audio,
      profile: state.profile ?? { name: shortKey(session!.account.pubkey) },
      pickFiles: () => fileInput.click(),
      terminal: () => void showTerminal(),
      inVR: () => w.renderer.xr.isPresenting,
      vrAvailable: () => state.vr,
      toggleVR: () => void (w.renderer.xr.isPresenting ? w.exitVR() : enterVR()),
    });
    $('backdrop').classList.add('gone');
    w.renderer.xr.addEventListener('sessionend', () => {
      $('hud-vr').hidden = !state.vr;
    });
  })());
}

async function enterVR() {
  try {
    await world!.enterVR();
    $('hud-vr').hidden = true;
  } catch (e) {
    session?.say(errorText(e), 'error');
    state.uplink = { text: errorText(e), tone: 'error' };
    if (!boot.hidden) render();
  }
}

async function launch(vr: boolean) {
  if (!session) return;
  audio.start();
  if (!world) await prepareWorld();
  boot.hidden = true;
  $('hud').hidden = false;
  $('hud-vr').hidden = !state.vr || vr;
  inWorld = true;
  audio.play('boot');
  session.say(`Welcome, ${state.profile?.name ?? 'operator'}`, 'ok');
  if (vr) await enterVR();
  setTimeout(() => $('hint').classList.add('gone'), 9000);
}

async function showTerminal() {
  if (world?.renderer.xr.isPresenting) await world.exitVR();
  $('hud').hidden = true;
  boot.hidden = false;
  render();
}

on('hud-terminal', showTerminal);
on('hud-vr', enterVR);
window.addEventListener('keydown', (e) => {
  if (!inWorld || !boot.hidden || (e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'ArrowLeft') world?.look(-40, 0);
  if (e.key === 'ArrowRight') world?.look(40, 0);
  if (e.key === 'ArrowUp') world?.look(0, -30);
  if (e.key === 'ArrowDown') world?.look(0, 30);
  if (e.key === 'p' || e.key === 'P') void session?.print();
  if (e.key === 'Escape') void showTerminal();
});

// Dev builds expose the live objects for browser automation; production builds drop this.
if (import.meta.env.DEV) Object.assign(window, { portal: { session: () => session, world: () => world } });

render();
if (state.address && new URLSearchParams(location.search).has('server') && accounts.active) void connect();

declare global {
  interface Window {
    nostr?: unknown;
  }
}
