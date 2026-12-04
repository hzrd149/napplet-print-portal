import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cups, listQueues } from '../server/src/cups.ts';
import { PrintRejected } from '../server/src/portal.ts';

test('private scheduler: discover, print, recover missing receipt, cancel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'portal-cups-'));
  const socket = join(root, 'cups.sock');
  const original = process.env.CUPS_SOCKET;
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  try {
    process.env.CUPS_SOCKET = socket;
    for (const dir of ['etc', 'run', 'cache', 'spool', 'tmp', 'log']) mkdirSync(join(root, dir));
    writeFileSync(
      join(root, 'files.conf'),
      `ServerRoot ${root}/etc
StateDir ${root}/run
CacheDir ${root}/cache
RequestRoot ${root}/spool
TempDir ${root}/tmp
ErrorLog ${root}/log/error
AccessLog ${root}/log/access
PageLog ${root}/log/page
FileDevice Yes
`,
    );
    writeFileSync(
      join(root, 'cupsd.conf'),
      `Listen ${socket}
Browsing Off
WebInterface No
<Policy default>
JobPrivateValues default
JobPrivateAccess default
<Limit Cancel-Job>
Require user @OWNER
Order deny,allow
</Limit>
<Limit All>
Order allow,deny
Allow all
</Limit>
</Policy>
`,
    );
    daemon = Bun.spawn(['cupsd', '-f', '-c', join(root, 'cupsd.conf'), '-s', join(root, 'files.conf')]);
    for (let tries = 0; !statSync(socket, { throwIfNoEntry: false })?.isSocket(); tries++) {
      if (tries >= 100 || daemon.exitCode !== null) throw Error('Private CUPS socket did not open');
      await Bun.sleep(50);
    }
    expect(await listQueues()).toEqual([]);
    execFileSync('lpadmin', ['-h', socket, '-p', 'smoke', '-E', '-v', 'file:/dev/null', '-m', 'raw']);
    execFileSync('cupsdisable', ['-h', socket, 'smoke']);
    expect(await listQueues()).toEqual(['smoke']);
    const title = crypto.randomUUID();
    const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
    await expect(cups.submit('missing', title, pdf, 'application/pdf')).rejects.toThrow(PrintRejected);
    await expect(cups.submit('missing', title, pdf, 'application/pdf')).rejects.toThrow(/^CUPS rejected the print job: client-error-/);
    expect(await cups.formats('smoke')).toContain('application/octet-stream');
    const id = await cups.submit('smoke', title, pdf, 'application/pdf');
    expect((await cups.inspect(title, 'smoke', id, false)).status).toBe('queued');
    expect((await cups.inspect('different job', 'smoke', id, true)).status).toBe('unknown');
    expect((await cups.inspect(title, 'smoke', null, false)).status).toBe('queued');
    expect((await cups.inspect(title, 'smoke', null, true)).status).toBe('cancellation requested');
    expect((await cups.inspect(title, 'smoke', id, false)).status).toBe('cancelled');
    expect((await cups.finished('smoke')).get(title)).toMatchObject({ id, status: 'cancelled' });
    // Every job template attribute, the media-col collection and page-ranges included, must encode
    // well enough that CUPS accepts it rather than answering client-error-bad-request.
    const withOptions = await cups.submit('smoke', crypto.randomUUID(), pdf, 'application/pdf', {
      copies: 2, sides: 'two-sided-long-edge', color: 'monochrome', orientation: 4,
      scaling: 'fit', numberUp: 2, pages: '1-2,4', media: 'iso_a4_210x297mm', borderless: true,
    });
    expect(withOptions).toBeGreaterThan(id);
    expect((await cups.capabilities('smoke')).copies).toBeGreaterThanOrEqual(1);
  } finally {
    if (original === undefined) delete process.env.CUPS_SOCKET;
    else process.env.CUPS_SOCKET = original;
    if (daemon) {
      daemon.kill();
      await daemon.exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
