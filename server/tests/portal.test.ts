import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { Client } from '@contextvm/mcp-sdk/client/index.js';
import { InMemoryTransport } from '@contextvm/mcp-sdk/inMemory.js';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { Portal } from '../src/portal.ts';
import { makeServer } from '../src/cvm.ts';
import { PROOF_KIND } from '../../src/protocol.ts';

test('two accounts: provision, authenticate, upload, retry, cancel and revoke', async () => {
  const db = new Database(':memory:');
  let printed = 0;
  const portal = new Portal(db, ['office'], {
    submit: async () => ++printed,
    inspect: async (_id, _printer, _cupsId, cancel) => (cancel ? 'cancellation requested' : 'queued'),
  });
  const alice = generateSecretKey(),
    bob = generateSecretKey(),
    serverKey = getPublicKey(generateSecretKey());
  const admin = getPublicKey(alice),
    user = getPublicKey(bob);
  portal.bootstrap(admin);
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
    await expect(call(bobSession, 'admin_users_add', policy)).rejects.toThrow('owner');
    await expect(call(bobSession, 'admin_users_set_role', { pubkey: user, admin: true })).rejects.toThrow('owner');
    await expect(call(bobSession, 'admin_users_remove', { pubkey: admin })).rejects.toThrow('owner');
    await expect(call(aliceSession, 'admin_users_remove', { pubkey: admin })).rejects.toThrow('owner');
    await expect(call(aliceSession, 'admin_users_set_role', { pubkey: admin, admin: false })).rejects.toThrow(
      'owner',
    );
    const bytes = Buffer.from('%PDF-1.4\nfixture');
    async function stage() {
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
    const job = await stage();
    await call(bobSession, 'jobs_submit', job);
    await call(bobSession, 'jobs_submit', job);
    expect(printed).toBe(1);
    await expect(call(bobSession, 'jobs_submit', await stage())).rejects.toThrow('quota');
    await expect(call(aliceSession, 'jobs_get', { id: job.id })).rejects.toThrow('unavailable');
    expect((await call(aliceSession, 'admin_jobs_cancel', { id: job.id })).status).toBe(
      'cancellation requested',
    );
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
