#!/usr/bin/env bun
// Start only the napplet's Vite dev server inside Kehto Paja.
// Use live CVM relays by default (PAJA_RELAYS overrides). Opens
// the runtime once Paja reports its URL. Extra args are forwarded to
// `kehto paja` (e.g. `bun run dev --theme light`). PAJA_NO_OPEN=1 skips opening;
// VITE_PORT changes the Vite port. Ctrl-C stops everything.
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TARGET_PORT = process.env.VITE_PORT ?? '5173';
const TARGET_URL = `http://127.0.0.1:${TARGET_PORT}`;

const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300).unref();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
process.on('exit', () => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
});
process.stdout.on('error', () => stop(0)); // e.g. output piped into `head`

function start(name, cmd, args, options = {}) {
  const child = spawn(cmd, args, { stdio: 'inherit', ...options });
  child.on('error', (error) => {
    console.error(`[dev] failed to start ${name}: ${error.message}`);
    stop(1);
  });
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`[dev] ${name} exited (${signal ?? code}); stopping.`);
    stop(signal ? 1 : (code ?? 1));
  });
  children.push(child);
  return child;
}

const pajaRelays = [...new Set((process.env.PAJA_RELAYS ??
  'wss://relay.contextvm.org,wss://bucket.coracle.social')
  .split(',').map((url) => url.trim()).filter(Boolean)
)];

// Paja spawns Vite with this process's environment, including an optional
// VITE_PRINT_SERVER to prefill a particular server.
const paja = start(
  'paja',
  'bun',
  [
    'run', '--bun', 'kehto', 'paja',
    '--target-url', TARGET_URL,
    '--relay-mode', 'live',
    ...pajaRelays.flatMap((url) => ['--relay-url', url]),
    ...process.argv.slice(2),
    '--',
    'bun', 'run', 'dev:vite', '--port', TARGET_PORT, '--strictPort',
  ],
  {
    cwd: root,
    stdio: ['inherit', 'pipe', 'inherit'],
    env: process.env,
  },
);

let opened = process.env.PAJA_NO_OPEN === '1';
let buffer = '';
paja.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
  if (opened) return;
  buffer += chunk.toString();
  const match = buffer.match(/Runtime URL: (\S+)/);
  if (match) {
    opened = true;
    openBrowser(match[1]);
  }
});

function openBrowser(url) {
  const [cmd, ...cmdArgs] =
    process.platform === 'darwin' ? ['open', url]
    : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url]
    : ['xdg-open', url];
  const opener = spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true });
  opener.on('error', () => console.warn(`Open ${url} in your browser.`));
  opener.unref();
}
