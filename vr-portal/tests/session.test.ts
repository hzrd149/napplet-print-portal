import { expect, test } from 'bun:test';
import { NO_CAPABILITIES, type PrintCapabilities } from '../../napplet/src/print-options.ts';
import type { Job } from '../../napplet/src/protocol.ts';
import { optionRows, typePages } from '../src/options.ts';
import { Session, type Cue } from '../src/session.ts';
import type { PrintClient } from '../src/cvm.ts';
import type { StagedDoc } from '../src/documents.ts';

const caps: PrintCapabilities = {
  ...NO_CAPABILITIES,
  copies: 99,
  media: { supported: ['iso_a4_210x297mm', 'na_letter_8.5x11in'], default: 'iso_a4_210x297mm' },
  sides: { supported: ['one-sided', 'two-sided-long-edge'], default: 'one-sided' },
  pageRanges: true,
};

test('option rows step through only what the queue supports', () => {
  const rows = optionRows(caps, { copies: 1 });
  expect(rows.map((r) => r.key)).toEqual(['copies', 'media', 'sides', 'pages']);
  const media = rows.find((r) => r.key === 'media')!;
  expect(media.value).toBe('Printer default');
  expect(media.step!(1).media).toBe('iso_a4_210x297mm');
  expect(media.step!(-1).media).toBe('na_letter_8.5x11in');
  const copies = rows[0];
  expect(copies.step!(-1).copies).toBe(1);
  // Copies stop at the portal's cap of 10, not the queue's 99.
  expect(optionRows(caps, { copies: 10 })[0].step!(1).copies).toBe(10);
  expect(optionRows(null, {})).toEqual([]);
});

test('the page keypad accepts only digits, dashes and commas', () => {
  let pages = '';
  for (const key of ['1', '-', '3', ',', 'x', '5']) pages = typePages(pages, key);
  expect(pages).toBe('1-3,5');
  expect(typePages(pages, 'back')).toBe('1-3,');
  expect(typePages(pages, 'clear')).toBe('');
});

function doc(name: string, text: string): StagedDoc {
  const bytes = new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
  return {
    id: crypto.randomUUID(),
    name,
    bytes,
    digest: name.padEnd(64, '0'),
    format: { mime: 'text/plain', label: 'Plain text', extensions: ['.txt'] },
  };
}

function fakeClient() {
  const calls: string[] = [];
  const jobs: Job[] = [];
  const client = {
    account: { pubkey: 'a'.repeat(64), admin: 0, owner: 0, enabled: 1, printers: 'office', daily_jobs: 10 },
    printers: async () => ({ printers: ['office', 'lab'], formats: { office: ['application/pdf', 'text/plain'], lab: ['application/pdf'] }, options: { office: caps, lab: null }, maxBlobBytes: 0 }),
    upload: async (d: { id: string }) => void calls.push(`upload ${d.id}`),
    submit: async (id: string, printer: string, options: object) => {
      calls.push(`submit ${printer} ${JSON.stringify(options)}`);
      const job: Job = { id, owner: 'a', printer, status: 'queued', created: Date.now(), options: JSON.stringify(options) };
      jobs.unshift(job);
      return job;
    },
    jobs: async () => jobs,
    job: async (id: string) => jobs.find((j) => j.id === id)!,
    cancel: async (id: string) => Object.assign(jobs.find((j) => j.id === id)!, { status: 'cancelled' }),
  };
  return { client: client as unknown as PrintClient, calls, jobs };
}

test('load, print, cancel by shredding, then archive', async () => {
  const { client, calls } = fakeClient();
  const session = new Session({ client, uploadBlob: async () => Promise.reject(Error('no blobs')) });
  const cues: Cue['type'][] = [];
  session.onCue((c) => cues.push(c.type));
  await session.refreshPrinters();
  expect(session.printer).toBe('office');
  expect(session.options).toEqual({ copies: 1, media: 'iso_a4_210x297mm', sides: 'one-sided' });

  const memo = doc('memo.txt', 'hello');
  session.addDocs([memo, memo]);
  expect(session.docs.length).toBe(1);
  await session.print();
  expect(session.message.tone).toBe('warn');

  session.load(memo.id);
  // The lab queue only takes PDF.
  session.stepPrinter(1);
  expect(session.problem).toContain('not supported');
  await session.print();
  expect(calls).toEqual([]);
  session.stepPrinter(1);
  expect(session.problem).toBe('');

  await session.print();
  expect(calls).toEqual([`upload ${memo.id}`, `submit office {"media":"iso_a4_210x297mm","sides":"one-sided"}`]);
  expect(session.docs).toEqual([]);
  expect(session.jobs[0].id).toBe(memo.id);
  expect(cues).toEqual(['printed']);

  await session.shredJob(memo.id);
  expect(session.jobs[0].status).toBe('cancelled');
  expect(session.visibleJobs.length).toBe(1);
  await session.shredJob(memo.id);
  expect(session.visibleJobs.length).toBe(0);
  session.stop();
});

test('a failed upload keeps the document loaded for a retry', async () => {
  const { client } = fakeClient();
  (client as unknown as { upload: () => Promise<void> }).upload = async () => {
    throw Error('relay timeout');
  };
  const session = new Session({ client, uploadBlob: async () => Promise.reject(Error('no blobs')) });
  await session.refreshPrinters();
  const memo = doc('memo.txt', 'hello');
  session.addDocs([memo]);
  session.load(memo.id);
  await session.print();
  expect(session.message).toEqual({ text: 'relay timeout', tone: 'error' });
  expect(session.loaded).toBe(memo.id);
  expect(session.busy).toBeNull();
  session.stop();
});
