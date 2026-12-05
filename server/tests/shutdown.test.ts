import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('serve exits successfully on SIGINT with an offline relay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'print-shutdown-'));
  const child = Bun.spawn([process.execPath, 'src/cli.ts', 'serve'], {
    cwd: join(import.meta.dir, '..'),
    env: {
      ...process.env, DATA_DIR: dir, PRINTERS: 'office', OWNER: 'ab'.repeat(32),
      RELAYS: 'ws://127.0.0.1:1', RELAY: undefined, PRINT_NSEC: undefined, PRINT_NSEC_FILE: undefined,
    },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 4000);
  try {
    let output = '';
    for await (const bytes of child.stdout) {
      output += Buffer.from(bytes).toString();
      if (output.includes('Print server: nprofile')) {
        child.kill('SIGINT');
        break;
      }
    }
    expect(output).toContain('Print server: nprofile');
    expect(await child.exited).toBe(0);
    const db = new Database(join(dir, 'portal.sqlite'), { readonly: true });
    try {
      expect(db.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
    } finally {
      db.close();
    }
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await child.exited;
    await rm(dir, { recursive: true, force: true });
  }
});
