import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bytesToHex } from 'nostr-tools/utils';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { decode, nsecEncode } from 'nostr-tools/nip19';

const cli = [process.execPath, join(import.meta.dir, '../src/cli.ts'), 'pubkey'];

function pubkey(env: Record<string, string | undefined>) {
  const dir = mkdtempSync(join(tmpdir(), 'print-env-key-'));
  try {
    const result = Bun.spawnSync(cli, {
      env: { ...process.env, DATA_DIR: dir, RELAYS: undefined, RELAY: undefined, PRINT_NSEC: undefined, PRINT_NSEC_FILE: undefined, ...env },
    });
    return { ...result, out: result.stdout.toString().trim(), err: result.stderr.toString(), keyWritten: existsSync(join(dir, 'server.key')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('PRINT_NSEC supplies the server key as an nsec or hex, without writing server.key', () => {
  const secret = generateSecretKey();
  for (const value of [nsecEncode(secret), bytesToHex(secret), ` ${nsecEncode(secret)}\n`]) {
    const result = pubkey({ PRINT_NSEC: value });
    expect(result.exitCode).toBe(0);
    expect((decode(result.out) as { data: { pubkey: string } }).data.pubkey).toBe(getPublicKey(secret));
    expect(result.keyWritten).toBe(false);
  }
});

test('an empty PRINT_NSEC is ignored, and a bad one is refused without echoing it', () => {
  expect(pubkey({ PRINT_NSEC: '' }).keyWritten).toBe(true);
  const bad = pubkey({ PRINT_NSEC: 'nsec1notakey' });
  expect(bad.exitCode).not.toBe(0);
  expect(bad.err).toContain('PRINT_NSEC');
  expect(bad.err).not.toContain('nsec1notakey');
});

test('PRINT_NSEC and PRINT_NSEC_FILE together are refused', () => {
  const result = pubkey({ PRINT_NSEC: bytesToHex(generateSecretKey()), PRINT_NSEC_FILE: '/nonexistent' });
  expect(result.exitCode).not.toBe(0);
  expect(result.err).toContain('not both');
});

test('RELAYS lists several CVM relays, and the legacy RELAY still works', () => {
  const key = bytesToHex(generateSecretKey());
  const relays = (env: Record<string, string>) =>
    (decode(pubkey({ PRINT_NSEC: key, ...env }).out) as { data: { relays: string[] } }).data.relays;
  expect(relays({ RELAYS: 'wss://a.example, wss://b.example,wss://c.example' }))
    .toEqual(['wss://a.example', 'wss://b.example', 'wss://c.example']);
  expect(relays({ RELAY: 'wss://old.example' })).toEqual(['wss://old.example']);
  expect(relays({ RELAYS: 'wss://new.example', RELAY: 'wss://old.example' })).toEqual(['wss://new.example']);
  expect(relays({ RELAYS: '', RELAY: 'wss://old.example' })).toEqual(['wss://old.example']);
});
