import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { Client } from '@contextvm/mcp-sdk/client/index.js';
import { InMemoryTransport } from '@contextvm/mcp-sdk/inMemory.js';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { Portal, PrintRejected } from '../src/portal.ts';
import { makeServer } from '../src/cvm.ts';
import { PROOF_KIND } from '../../napplet/src/protocol.ts';
import { NO_CAPABILITIES, type PrintCapabilities, type PrintOptions } from '../../napplet/src/print-options.ts';

const office: PrintCapabilities = {
  ...NO_CAPABILITIES,
  copies: 9999,
  media: { supported: ['iso_a4_210x297mm', 'na_letter_8.5x11in'], default: 'na_letter_8.5x11in' },
  sides: { supported: ['one-sided', 'two-sided-long-edge'], default: 'one-sided' },
  pageRanges: true,
};

test('two accounts: provision, authenticate, upload, retry, cancel and revoke', async () => {
  const db = new Database(':memory:');
  let printed = 0;
  const handed: string[] = [];
  let sent: PrintOptions | undefined;
  let finished = new Map<string, { id: number; status: string; reason?: string | null }>();
  const portal = new Portal(db, ['office'], {
    submit: async (_printer, _title, _document, format, options) => {
      handed.push(format);
      sent = options;
      return ++printed;
    },
    formats: async () => ['application/octet-stream', 'image/png', 'text/plain'],
    capabilities: async () => office,
    inspect: async (_id, _printer, _cupsId, cancel) => ({ status: cancel ? 'cancellation requested' : 'queued' }),
    finished: async () => finished,
  });
  const alice = generateSecretKey(),
    bob = generateSecretKey(),
    serverKey = getPublicKey(generateSecretKey());
  const admin = getPublicKey(alice),
    user = getPublicKey(bob);
  portal.setOwner(admin);
  const server = makeServer(portal, serverKey);
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const aliceSession = getPublicKey(generateSecretKey()),
    bobSession = getPublicKey(generateSecretKey());
  async function call(session: string, name: string, args: Record<string, unknown> = {}) {
    const r = await client.callTool({ name, arguments: args, _meta: { clientPubkey: session } });
    if (r.isError) throw Error(JSON.stringify(r.content));
    return r.structuredContent as Record<string, unknown>;
  }
  async function login(secret: Uint8Array, session: string) {
    const { challenge } = await call(session, 'auth_challenge');
    const proof = finalizeEvent(
      {
        kind: PROOF_KIND,
        content: '',
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['p', serverKey],
          ['session', session],
          ['alt', 'Print Portal login'],
          ['challenge', String(challenge)],
        ],
      },
      secret,
    );
    await call(session, 'login', { proof });
    await expect(call(session, 'login', { proof })).rejects.toThrow('Invalid login proof');
  }
  try {
    await login(alice, aliceSession);
    const policy = { pubkey: user, printers: ['office'], daily_jobs: 1, enabled: true };
    await call(aliceSession, 'admin_users_add', policy);
    await login(bob, bobSession);
    await expect(call(bobSession, 'admin_users_list')).rejects.toThrow('owner');
    await call(aliceSession, 'admin_users_set_role', { pubkey: user, admin: true });
    expect((await call(bobSession, 'admin_jobs_list')).jobs).toHaveLength(0);
    const view = await call(bobSession, 'admin_printers_list');
    expect((view.printers as { name: string }[]).map((p) => p.name)).toEqual(portal.queues);
    expect(view.users as { pubkey: string; printers: string }[]).toContainEqual(
      expect.objectContaining({ pubkey: user, printers: 'office' }),
    );
    const grant = (session: string, pubkey: string, granted: boolean, printer = 'office') =>
      call(session, 'admin_printers_grant', { printer, pubkey, granted });
    await grant(bobSession, user, false);
    expect(portal.db.query('SELECT printers FROM users WHERE pubkey=?').get(user)).toEqual({ printers: '' });
    await call(aliceSession, 'admin_users_update', { pubkey: user, daily_jobs: 2 });
    expect(portal.user(user)).toMatchObject({ daily_jobs: 2, printers: '' });
    await expect(call(aliceSession, 'admin_users_update', {
      pubkey: user, printers: ['office'], previous_printers: 'office',
    })).rejects.toThrow('Printer grants changed');
    await call(aliceSession, 'admin_users_update', { pubkey: user, daily_jobs: 1 });
    await grant(bobSession, user, true);
    await grant(bobSession, user, true);
    expect(portal.db.query('SELECT printers FROM users WHERE pubkey=?').get(user)).toEqual({ printers: 'office' });
    expect(
      portal.db.query("SELECT action FROM audit WHERE action IN ('grant','revoke') ORDER BY rowid").all(),
    ).toEqual([{ action: 'revoke' }, { action: 'grant' }]);
    await expect(grant(bobSession, admin, true)).rejects.toThrow('owner');
    await expect(grant(bobSession, user, true, 'nowhere')).rejects.toThrow('Unknown queue');
    await expect(grant(bobSession, serverKey, true)).rejects.toThrow('Unknown account');
    await grant(aliceSession, admin, true);
    await grant(aliceSession, admin, false);
    await expect(call(bobSession, 'admin_users_add', policy)).rejects.toThrow('owner');
    await expect(call(bobSession, 'admin_users_set_role', { pubkey: user, admin: true })).rejects.toThrow('owner');
    await expect(call(bobSession, 'admin_users_remove', { pubkey: admin })).rejects.toThrow('owner');
    await expect(call(aliceSession, 'admin_users_remove', { pubkey: admin })).rejects.toThrow('owner');
    await expect(call(aliceSession, 'admin_users_set_role', { pubkey: admin, admin: false })).rejects.toThrow(
      'owner',
    );
    async function stage(bytes = Buffer.from('%PDF-1.4\nfixture')) {
      const id = crypto.randomUUID();
      await call(bobSession, 'uploads_begin', {
        id,
        size: bytes.length,
        digest: createHash('sha256').update(bytes).digest('hex'),
      });
      const chunk = { id, pos: 0, data: bytes.toString('base64') };
      await call(bobSession, 'uploads_put', chunk);
      await call(bobSession, 'uploads_put', chunk);
      return { id, printer: 'office' };
    }
    expect(await call(bobSession, 'printers_list')).toEqual({
      printers: ['office'],
      formats: { office: ['application/pdf', 'image/png', 'text/plain'] },
      options: { office },
      max_blob_bytes: 0,
    });
    // Sniffed on the server: a JPEG is refused where CUPS lists none, before any quota is spent.
    const jpeg = await stage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]));
    await expect(call(bobSession, 'jobs_submit', jpeg)).rejects.toThrow('office cannot print this file type');
    await expect(call(bobSession, 'jobs_submit', await stage(Buffer.from([0, 1, 2])))).rejects.toThrow(
      'cannot print this file type',
    );
    const job = await stage(Buffer.from('Hello\r\n\fprinter\n'));
    // Settings the queue does not list are refused before any quota is spent too.
    await expect(call(bobSession, 'jobs_submit', { ...job, options: { media: 'iso_a3_297x420mm' } })).rejects.toThrow(
      'does not support',
    );
    await expect(call(bobSession, 'jobs_submit', { ...job, options: { copies: 11 } })).rejects.toThrow('between 1 and 10');
    await expect(call(bobSession, 'jobs_submit', { ...job, options: { staple: true } })).rejects.toThrow();
    expect(printed).toBe(0);
    const options = { copies: 2, sides: 'two-sided-long-edge', pages: '3, 1-2' };
    await call(bobSession, 'jobs_submit', { ...job, options });
    await call(bobSession, 'jobs_submit', { ...job, options });
    expect(printed).toBe(1);
    expect(handed).toEqual(['text/plain']);
    const stored = { copies: 2, sides: 'two-sided-long-edge', pages: '1-2,3' };
    expect(sent).toEqual(stored);
    expect(JSON.parse(portal.job(job.id)!.options)).toEqual(stored);
    await expect(call(bobSession, 'jobs_submit', await stage())).rejects.toThrow('quota');
    await expect(call(aliceSession, 'jobs_get', { id: job.id })).rejects.toThrow('unavailable');
    expect((await call(aliceSession, 'admin_jobs_cancel', { id: job.id })).status).toBe(
      'cancellation requested',
    );
    expect((await call(aliceSession, 'admin_printers_list')).printers).toEqual([
      { name: 'office', active: 1, today: 1 },
    ]);
    finished = new Map([[job.id, { id: 2, status: 'cancelled' }]]);
    expect((await call(aliceSession, 'admin_printers_list')).printers).toEqual([
      { name: 'office', active: 1, today: 1 },
    ]);
    finished.set(job.id, { id: 1, status: 'cancelled', reason: 'job-canceled-at-device' });
    expect((await call(aliceSession, 'admin_printers_list')).printers).toEqual([
      { name: 'office', active: 0, today: 1 },
    ]);
    expect(portal.job(job.id)).toMatchObject({ status: 'cancelled', reason: 'job-canceled-at-device' });
    const second = getPublicKey(generateSecretKey());
    await login(bob, second);
    expect((await call(second, 'jobs_list')).jobs).toHaveLength(1);
    await call(aliceSession, 'admin_users_update', { ...policy, enabled: false });
    await expect(call(bobSession, 'jobs_list')).rejects.toThrow('not enabled');
    await expect(call(second, 'jobs_list')).rejects.toThrow('not enabled');
    await call(aliceSession, 'admin_users_remove', { pubkey: user });
    await call(aliceSession, 'admin_users_add', policy);
    await expect(call(bobSession, 'jobs_list')).rejects.toThrow('Sign in again');
    expect(portal.user(user).admin).toBe(0);
  } finally {
    await client.close();
    await server.close();
    db.close();
  }
});

test('a confirmed rejection frees quota; an uncertain handoff remains idempotent and counts', async () => {
  using db = new Database(':memory:');
  let submissions = 0;
  const portal = new Portal(db, ['office'], {
    async submit() {
      if (++submissions === 1) throw new PrintRejected('Queue rejected the job');
      throw Error('Receipt lost');
    },
    inspect: async () => ({ status: 'unknown', reason: 'CUPS has no record of this job' }),
    formats: async () => { throw Error('Scheduler unavailable'); },
    capabilities: async () => NO_CAPABILITIES,
    finished: async () => { throw Error('Scheduler unavailable'); },
  });
  const user = getPublicKey(generateSecretKey());
  portal.setOwner(user);
  portal.edit(user, user, { printers: ['office'], daily_jobs: 1 });

  function stage() {
    const bytes = Buffer.from('%PDF-1.4\nfixture');
    const id = crypto.randomUUID();
    portal.begin(user, id, bytes.length, createHash('sha256').update(bytes).digest('hex'));
    portal.put(user, id, 0, bytes.toString('base64'));
    return id;
  }

  const rejected = stage();
  expect(await portal.submit(user, rejected, 'office')).toMatchObject({ status: 'rejected', reason: 'Queue rejected the job' });
  expect((await portal.submit(user, rejected, 'office')).status).toBe('rejected');
  expect((await portal.inspect(user, rejected, false, false)).status).toBe('rejected');
  expect(portal.jobsToday(user)).toBe(0);
  expect(await portal.printerStats()).toEqual([{ name: 'office', active: 0, today: 0 }]);

  const uncertain = stage();
  const lost = await portal.submit(user, uncertain, 'office');
  expect(lost.status).toBe('unknown');
  expect(lost.reason).toContain('Receipt lost');
  expect((await portal.submit(user, uncertain, 'office')).status).toBe('unknown');
  // CUPS finding nothing keeps the original explanation.
  expect((await portal.inspect(user, uncertain, false, false)).reason).toContain('Receipt lost');
  expect(portal.jobsToday(user)).toBe(1);
  expect(await portal.printerStats()).toEqual([{ name: 'office', active: 1, today: 1 }]);
  await expect(portal.submit(user, stage(), 'office')).rejects.toThrow('Daily job quota reached');
  expect(submissions).toBe(2);
});

test('the configured owner is the owner: a new OWNER takes over, and nothing about it is stored', () => {
  using db = new Database(':memory:');
  // A v0.1.0 database recorded its owner in server_owner; that table is dropped.
  const legacy = getPublicKey(generateSecretKey());
  db.exec(`CREATE TABLE users(pubkey TEXT PRIMARY KEY, admin INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1, printers TEXT NOT NULL DEFAULT '', daily_jobs INTEGER NOT NULL DEFAULT 10);
    CREATE TABLE server_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1), pubkey TEXT NOT NULL REFERENCES users(pubkey));
    CREATE VIEW accounts AS SELECT users.*, EXISTS(SELECT 1 FROM server_owner o WHERE o.pubkey=users.pubkey) AS owner FROM users;`);
  db.run('INSERT INTO users(pubkey,admin) VALUES(?,1)', [legacy]);
  db.run('INSERT INTO server_owner VALUES(1,?)', [legacy]);
  const queue = {
    submit: async () => 1, formats: async () => [], capabilities: async () => NO_CAPABILITIES,
    inspect: async () => ({ status: 'queued' }), finished: async () => new Map(),
  };
  const portal = new Portal(db, ['office'], queue);
  expect(db.query("SELECT name FROM sqlite_master WHERE name IN ('server_owner','accounts')").all()).toEqual([]);
  expect(() => portal.edit(legacy, legacy, { daily_jobs: 5 })).toThrow('Server owner required');

  const first = getPublicKey(generateSecretKey()), second = getPublicKey(generateSecretKey());
  portal.setOwner(first);
  expect(portal.user(first)).toMatchObject({ admin: 1, enabled: 1, owner: 1 });
  portal.edit(first, second, { create: true, enabled: false });

  // Restart with a different OWNER: they are enabled, made an admin and take over.
  const restarted = new Portal(db, ['office'], queue);
  restarted.setOwner(second);
  expect(restarted.user(second)).toMatchObject({ admin: 1, enabled: 1, owner: 1 });
  expect(restarted.user(first)).toMatchObject({ admin: 1, owner: 0 });
  expect(() => restarted.edit(first, second, { daily_jobs: 1 })).toThrow('Server owner required');
  restarted.edit(second, first, { admin: false });
  expect(restarted.user(first).admin).toBe(0);
});
