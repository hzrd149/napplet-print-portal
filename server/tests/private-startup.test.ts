import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { decode, nsecEncode } from 'nostr-tools/nip19';

test('serve subscribes without publishing and uses the invitation printed by pubkey', async () => {
  const messages: string[] = [];
  const subscribed = Promise.withResolvers<void>();
  const relay = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, server) {
      if (!server.upgrade(req)) return new Response(null, { status: 400 });
    },
    websocket: {
      message(socket, raw) {
        const [type, id] = JSON.parse(String(raw));
        messages.push(type);
        if (type === 'REQ') {
          socket.send(JSON.stringify(['EOSE', id]));
          subscribed.resolve();
        }
        if (type === 'EVENT') socket.send(JSON.stringify(['OK', id.id, true, '']));
      },
    },
  });
  const dir = mkdtempSync(join(tmpdir(), 'print-cli-'));
  const keyFile = join(dir, 'credential');
  const secret = generateSecretKey();
  const url = `ws://127.0.0.1:${relay.port}`;
  const cli = [process.execPath, join(import.meta.dir, '../src/cli.ts')];
  const env = { ...process.env, DATA_DIR: dir, PRINT_NSEC_FILE: join(dir, 'unused'), RELAYS: 'invalid', RELAY: undefined };
  let child;
  try {
    writeFileSync(keyFile, nsecEncode(secret), { mode: 0o600 });
    const result = Bun.spawnSync([...cli, 'pubkey', '--key-file', keyFile, '--relays', url], { env });
    expect(result.exitCode).toBe(0);
    const invitation = result.stdout.toString().trim();
    expect(decode(invitation)).toMatchObject({ type: 'nprofile', data: { pubkey: getPublicKey(secret), relays: [url] } });

    child = Bun.spawn([...cli, 'serve', getPublicKey(generateSecretKey()), '--printers', 'test',
      '--cvm-key', nsecEncode(secret), '--relays', url], { env, stdout: 'pipe', timeout: 5000 });
    let output = '';
    for await (const chunk of child.stdout) {
      output += Buffer.from(chunk).toString();
      if (output.includes(`Print server: ${invitation}`)) break;
    }
    expect(output).toContain(`Print server: ${invitation}`);
    await Promise.race([subscribed.promise, child.exited]);
    expect(messages).toContain('REQ');
    child.kill('SIGINT');
    expect(await child.exited).toBe(0);
    expect(messages).not.toContain('EVENT');
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await child?.exited;
    await relay.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 10000);
