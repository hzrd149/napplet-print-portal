import { request } from 'node:http';
import { userInfo } from 'node:os';
import { isAbsolute } from 'node:path';
import {
  decodeIppResponse,
  encodeIppRequest,
  IppOperation,
  IppStatusCode,
  IppTag,
  type IppAttribute,
  type IppOperationId,
  type IppResponse,
} from '@pnosolutions/ipp-core';
import {
  LANDSCAPE,
  mediaSize,
  parsePageRanges,
  PORTRAIT,
  type Choice,
  type PrintCapabilities,
  type PrintOptions,
} from '../../napplet/src/print-options.ts';
import { PrintRejected, type Queue } from './portal.ts';

// CUPS extension outside the codec's enum of standard IPP operations.
const GET_PRINTERS = 0x4002;
const states: Record<number, string> = {
  3: 'queued',
  4: 'held',
  5: 'printing',
  6: 'stopped',
  7: 'cancelled',
  8: 'failed',
  9: 'completed',
};

const statusNames = new Map<number, string>(
  Object.entries(IppStatusCode).map(([name, code]) => [code, name.replace(/[A-Z]/g, (c, i) => (i ? '-' : '') + c.toLowerCase())]),
);

/** `client-error-not-found (0x0406): No such job`, using CUPS's own explanation when it gives one. */
export function describeStatus(response: IppResponse) {
  const code = response.statusCode;
  const name = statusNames.get(code) ?? 'status';
  const message = response.groups
    .find((g) => g.tag === IppTag.OperationAttributes)
    ?.attributes.find((a) => a.name === 'status-message')?.value;
  const hex = '0x' + code.toString(16).padStart(4, '0');
  return `${name} (${hex})` + (typeof message === 'string' && message ? `: ${message}` : '');
}

/** Socket failures name the socket, so a stopped scheduler is obvious in the log. */
function unreachable(socketPath: string, error: unknown, seconds: number) {
  const code = (error as { code?: string; name?: string })?.code ?? (error as { name?: string })?.name;
  const reason = code === 'TimeoutError' || code === 'ABORT_ERR' ? `no answer within ${seconds} s` : code ?? String(error);
  return Error(`CUPS unreachable at ${socketPath}: ${reason}`, { cause: error });
}

function attr(tag: number, name: string, value: IppAttribute['value']): IppAttribute {
  return { tag, name, value };
}

async function send(
  path: string,
  operation: IppOperationId | typeof GET_PRINTERS,
  attrs: IppAttribute[],
  data?: Buffer,
  jobAttrs: IppAttribute[] = [],
) {
  const socketPath = process.env.CUPS_SOCKET ?? '/run/cups/cups.sock';
  if (!isAbsolute(socketPath)) throw Error('CUPS_SOCKET must be an absolute Unix socket path');
  const body = encodeIppRequest({
    operation: operation as IppOperationId,
    groups: [
      {
        tag: IppTag.OperationAttributes,
        attributes: [
          attr(IppTag.Charset, 'attributes-charset', 'utf-8'),
          attr(IppTag.NaturalLanguage, 'attributes-natural-language', 'en'),
          ...attrs,
        ],
      },
      ...(jobAttrs.length ? [{ tag: IppTag.JobAttributes, attributes: jobAttrs }] : []),
    ],
    data,
  });
  // 10 s, plus a second per MiB of document so a large Print-Job has time to cross.
  const seconds = 10 + Math.ceil((data?.length ?? 0) / 1048576);
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method: 'POST',
        signal: AbortSignal.timeout(seconds * 1000),
        headers: { Host: 'localhost', 'Content-Type': 'application/ipp', 'Content-Length': body.length },
      },
      (res) => {
        res.on('error', reject);
        if (res.statusCode !== 200) {
          req.destroy(new Error(`CUPS HTTP status ${res.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) req.destroy(new Error('CUPS response too large'));
          else chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
      },
    );
    req.on('error', (error) =>
      reject(/^CUPS /.test(error.message) ? error : unreachable(socketPath, error, seconds)),
    );
    req.end(body);
  });
  return decodeIppResponse(bytes);
}

function groups(response: IppResponse, tag: number) {
  if (response.statusCode >= 0x0100) throw Error(`CUPS ${describeStatus(response)}`);
  return response.groups
    .filter((g) => g.tag === tag)
    .map((g) => Object.fromEntries(g.attributes.map((a) => [a.name, a.value])));
}

/** Startup guidance only: a reachable scheduler with no queues differs from a missing socket. */
export async function listQueues(): Promise<string[] | null> {
  try {
    const response = await send('/', GET_PRINTERS, [
      attr(IppTag.Keyword, 'requested-attributes', 'printer-name'),
    ]);
    if (response.statusCode === IppStatusCode.ClientErrorNotFound) return [];
    return groups(response, IppTag.PrinterAttributes)
      .map((g) => g['printer-name'])
      .filter((v): v is string => typeof v === 'string')
      .sort();
  } catch {
    return null;
  }
}

function queueRequest(
  printer: string,
  operation: IppOperationId,
  attrs: IppAttribute[],
  data?: Buffer,
  jobAttrs?: IppAttribute[],
) {
  const path = '/printers/' + encodeURIComponent(printer);
  return send(
    path,
    operation,
    [
      attr(IppTag.Uri, 'printer-uri', 'ipp://localhost' + path),
      attr(IppTag.NameWithoutLanguage, 'requesting-user-name', userInfo().username),
      ...attrs,
    ],
    data,
    jobAttrs,
  );
}

const capabilityAttributes = [
  'copies-supported',
  'media-supported', 'media-default',
  'sides-supported', 'sides-default',
  'print-color-mode-supported', 'print-color-mode-default',
  'orientation-requested-supported', 'orientation-requested-default',
  'print-scaling-supported', 'print-scaling-default',
  'number-up-supported', 'number-up-default',
  'page-ranges-supported',
  'media-bottom-margin-supported', 'media-left-margin-supported',
  'media-right-margin-supported', 'media-top-margin-supported',
];

const list = (value: unknown) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

/** The upper bound of a rangeOfInteger, which the codec hands back as 8 raw bytes. */
function rangeMax(value: unknown) {
  if (typeof value === 'number') return value;
  if (value instanceof Uint8Array && value.length === 8)
    return new DataView(value.buffer, value.byteOffset, 8).getInt32(4, false);
  return 1;
}

/** The queue's printer attributes as the settings the portal offers. Exported for tests. */
export function capabilitiesFrom(a: Record<string, unknown>): PrintCapabilities {
  function choice<T>(name: string, keep: (v: unknown) => v is T): Choice<T> {
    const supported = [...new Set(list(a[`${name}-supported`]).filter(keep))];
    const own = a[`${name}-default`];
    return { supported, default: keep(own) && supported.includes(own) ? own : null };
  }
  const keyword = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9._-]{1,64}$/.test(v);
  // Integer lists only: a rangeOfInteger here (some drivers) would need expanding, and 1..16 says little.
  const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16;
  const margins = ['bottom', 'left', 'right', 'top'].map((edge) => list(a[`media-${edge}-margin-supported`]));
  return {
    copies: Math.max(1, rangeMax(a['copies-supported'])),
    // `custom_min_…`/`custom_max_…` bound custom sizes; they are not sizes to print on.
    media: choice('media', (v): v is string => keyword(v) && !v.startsWith('custom_')),
    sides: choice('sides', keyword),
    color: choice('print-color-mode', keyword),
    orientation: choice('orientation-requested', (v): v is number => v === PORTRAIT || v === LANDSCAPE),
    scaling: choice('print-scaling', keyword),
    numberUp: choice('number-up', count),
    pageRanges: a['page-ranges-supported'] === true,
    borderless: margins.every((m) => m.includes(0)),
  };
}

function range(from: number, to: number) {
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, from, false);
  view.setInt32(4, to, false);
  return bytes;
}

/** Job template attributes for options already checked against the queue. */
export function jobTemplate(options: PrintOptions): IppAttribute[] {
  const out: IppAttribute[] = [];
  if (options.copies) out.push(attr(IppTag.Integer, 'copies', options.copies));
  const size = options.borderless && options.media ? mediaSize(options.media) : null;
  if (size)
    out.push(
      attr(IppTag.BegCollection, 'media-col', {
        'media-size': { 'x-dimension': size.x, 'y-dimension': size.y },
        'media-bottom-margin': 0,
        'media-left-margin': 0,
        'media-right-margin': 0,
        'media-top-margin': 0,
      }),
    );
  else if (options.media) out.push(attr(IppTag.Keyword, 'media', options.media));
  if (options.sides) out.push(attr(IppTag.Keyword, 'sides', options.sides));
  if (options.color) out.push(attr(IppTag.Keyword, 'print-color-mode', options.color));
  if (options.orientation) out.push(attr(IppTag.Enum, 'orientation-requested', options.orientation));
  if (options.scaling) out.push(attr(IppTag.Keyword, 'print-scaling', options.scaling));
  if (options.numberUp) out.push(attr(IppTag.Integer, 'number-up', options.numberUp));
  if (options.pages)
    out.push(attr(IppTag.RangeOfInteger, 'page-ranges', parsePageRanges(options.pages).map(([a, b]) => range(a, b))));
  return out;
}

const jobAttributes = attr(IppTag.Keyword, 'requested-attributes', [
  'job-id', 'job-name', 'job-state', 'job-printer-uri', 'job-state-reasons', 'job-printer-state-message',
]);

const quietReasons = new Set(['none', 'job-completed-successfully', 'job-printing', 'job-queued', 'job-incoming']);

/** Why CUPS holds, stopped, cancelled or failed a job: its printer message, else its state reasons. */
export function jobReason(job: Record<string, unknown>, state: number) {
  if (![4, 6, 7, 8].includes(state)) return null;
  const message = job['job-printer-state-message'];
  if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 200);
  const reasons = list(job['job-state-reasons']).filter((r): r is string => typeof r === 'string' && !quietReasons.has(r));
  return reasons.join(', ').slice(0, 200) || null;
}

function jobsOnQueue(response: IppResponse, printer: string) {
  const suffix = '/' + encodeURIComponent(printer);
  return groups(response, IppTag.JobAttributes)
    .filter((job) => typeof job['job-printer-uri'] === 'string' && job['job-printer-uri'].endsWith(suffix));
}

export const cups: Queue = {
  async submit(printer, title, document, format, options = {}) {
    const result = await queueRequest(
      printer,
      IppOperation.PrintJob,
      [
        attr(IppTag.NameWithoutLanguage, 'job-name', title),
        attr(IppTag.MimeMediaType, 'document-format', format),
      ],
      document,
      jobTemplate(options),
    );
    if (result.statusCode >= 0x0400 && result.statusCode < 0x0600)
      throw new PrintRejected(`CUPS rejected the print job: ${describeStatus(result)}`);
    const id = groups(result, IppTag.JobAttributes)[0]?.['job-id'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw Error('Missing CUPS receipt');
    return id;
  },
  async formats(printer) {
    const result = await queueRequest(printer, IppOperation.GetPrinterAttributes, [
      attr(IppTag.Keyword, 'requested-attributes', 'document-format-supported'),
    ]);
    const value = groups(result, IppTag.PrinterAttributes)[0]?.['document-format-supported'];
    return (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');
  },
  async capabilities(printer) {
    const result = await queueRequest(printer, IppOperation.GetPrinterAttributes, [
      attr(IppTag.Keyword, 'requested-attributes', capabilityAttributes),
    ]);
    return capabilitiesFrom(groups(result, IppTag.PrinterAttributes)[0] ?? {});
  },
  async finished(printer) {
    const result = await queueRequest(printer, IppOperation.GetJobs, [
      attr(IppTag.Keyword, 'which-jobs', 'completed'),
      jobAttributes,
    ]);
    const finished = new Map<string, { id: number; status: string; reason: string | null }>();
    for (const job of jobsOnQueue(result, printer)) {
      const { 'job-name': title, 'job-id': id, 'job-state': state } = job;
      if (typeof title === 'string' && typeof id === 'number' && typeof state === 'number' && state >= 7 && states[state])
        finished.set(title, { id, status: states[state], reason: jobReason(job, state) });
    }
    return finished;
  },
  async inspect(title, printer, cupsId, cancel) {
    const lookup =
      cupsId === null ? attr(IppTag.Keyword, 'which-jobs', 'all') : attr(IppTag.Integer, 'job-id', cupsId);
    const result = await queueRequest(
      printer,
      cupsId === null ? IppOperation.GetJobs : IppOperation.GetJobAttributes,
      [lookup, jobAttributes],
    );
    if (
      result.statusCode === IppStatusCode.ClientErrorNotFound ||
      result.statusCode === IppStatusCode.ClientErrorGone
    )
      return { status: 'unknown', reason: 'CUPS has no record of this job' };
    const job = jobsOnQueue(result, printer).find((g) => g['job-name'] === title);
    const id = job?.['job-id'],
      state = job?.['job-state'];
    if (typeof id !== 'number' || typeof state !== 'number' || (cupsId !== null && id !== cupsId))
      return { status: 'unknown', reason: 'CUPS has no record of this job' };

    if (cancel && state >= 3 && state <= 6) {
      groups(
        await queueRequest(printer, IppOperation.CancelJob, [attr(IppTag.Integer, 'job-id', id)]),
        IppTag.JobAttributes,
      );
      return { status: 'cancellation requested', reason: null };
    }
    return { status: states[state] ?? 'unknown', reason: jobReason(job ?? {}, state) };
  },
};
