// The VR portal's protocol client against the real server tools over an
// in-memory MCP link, with a fake CUPS. Nothing prints.
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { Client } from '@contextvm/mcp-sdk/client/index.js';
import { InMemoryTransport } from '@contextvm/mcp-sdk/inMemory.js';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { Portal } from '../../server/src/portal.ts';
import { makeServer } from '../../server/src/cvm.ts';
import { CHUNK_BYTES } from '../../napplet/src/protocol.ts';
import { NO_CAPABILITIES, type PrintOptions } from '../../napplet/src/print-options.ts';
import { PrintClient, type ProofSigner } from '../src/cvm.ts';

function setup() {
  const db = new Database(':memory:');
  const submitted: { printer: string; size: number; options: PrintOptions }[] = [];
  const portal = new Portal(db, ['office'], {
    submit: async (printer, _title, document, _format, options) => {
      submitted.push({ printer, size: document.length, options: options ?? {} });
      return submitted.length;
    },
    formats: async () => ['text/plain'],
    capabilities: async () => ({ ...NO_CAPABILITIES, copies: 99 }),
    inspect: async (_id, _printer, _cupsId, cancel) => ({ status: cancel ? 'cancelled' : 'processing' }),
    finished: async () => new Map(),
  });
  const secret = generateSecretKey();
  const user = getPublicKey(secret);
  portal.setOwner(user);
  db.run("UPDATE users SET printers='office' WHERE pubkey=?", [user]);
  const serverKey = getPublicKey(generateSecretKey());
  const signer: ProofSigner & { signed: number } = {
    signed: 0,
    getPublicKey: async () => user,
    signEvent: async (template) => {
      signer.signed++;
      return finalizeEvent(template, secret);
    },
  };
  return { portal, serverKey, signer, submitted, user };
}

async function link(serverKey: string, portal: Portal) {
  const server = makeServer(portal, serverKey);
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const session = getPublicKey(generateSecretKey());
  return { server, link: { client, session, meta: { clientPubkey: session }, close: () => client.close() } };
}

test('signs in, uploads in chunks, resumes, submits, lists and cancels', async () => {
  const { portal, serverKey, signer, submitted, user } = setup();
  const { server, link: l } = await link(serverKey, portal);
  const print = new PrintClient({ pubkey: serverKey }, l, signer);
  await expect(print.printers()).rejects.toThrow('Sign in again');

  const steps: string[] = [];
  const account = await print.login((s) => steps.push(s));
  expect(steps).toEqual(['contact', 'sign', 'verify']);
  expect(account.pubkey).toBe(user);
  expect(signer.signed).toBe(1);

  const list = await print.printers();
  expect(list.printers).toEqual(['office']);
  expect(list.formats.office).toEqual(['application/pdf', 'text/plain']);

  const bytes = new TextEncoder().encode('hello from cyberspace\n'.repeat(1200));
  expect(bytes.length).toBeGreaterThan(2 * CHUNK_BYTES);
  const doc = { id: crypto.randomUUID(), digest: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
  const progress: number[] = [];
  await print.upload(doc, { kind: 'chunks', bytes }, (p) => progress.push(p));
  expect(progress.at(-1)).toBe(1);
  // A second pass skips every stored chunk.
  await print.upload(doc, { kind: 'chunks', bytes });

  const job = await print.submit(doc.id, 'office', { copies: 2 }, false);
  expect(job.printer).toBe('office');
  expect(submitted).toEqual([{ printer: 'office', size: bytes.length, options: { copies: 2 } }]);
  // A retry returns the same job and never prints twice.
  expect((await print.submit(doc.id, 'office', { copies: 2 }, false)).id).toBe(job.id);
  expect(submitted.length).toBe(1);

  expect((await print.jobs()).map((j) => j.id)).toEqual([job.id]);
  expect((await print.cancel(job.id)).status).toBe('cancelled');

  await print.logout();
  await server.close();
});

test('signs in again by itself when the server forgets the session', async () => {
  const { portal, serverKey, signer } = setup();
  const first = await link(serverKey, portal);
  const print = new PrintClient({ pubkey: serverKey }, first.link, signer);
  await print.login();
  // A restarted server has an empty session table but sees the same session key.
  await first.server.close();
  const second = makeServer(portal, serverKey);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await second.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  Object.assign(first.link, { client });
  expect((await print.printers()).printers).toEqual(['office']);
  expect(signer.signed).toBe(2);
  await second.close();
});

test('refuses a proof from a signer that changed keys', async () => {
  const { portal, serverKey, signer } = setup();
  const { server, link: l } = await link(serverKey, portal);
  const other = generateSecretKey();
  const swapped: ProofSigner = { getPublicKey: signer.getPublicKey, signEvent: async (t) => finalizeEvent(t, other) };
  await expect(new PrintClient({ pubkey: serverKey }, l, swapped).login()).rejects.toThrow('different key');
  await server.close();
});
