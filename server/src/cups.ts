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

function attr(tag: number, name: string, value: IppAttribute['value']): IppAttribute {
  return { tag, name, value };
}

async function send(
  path: string,
  operation: IppOperationId | typeof GET_PRINTERS,
  attrs: IppAttribute[],
  data?: Buffer,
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
    ],
    data,
  });
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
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
    req.on('error', reject);
    req.end(body);
  });
  return decodeIppResponse(bytes);
}

function groups(response: IppResponse, tag: number) {
  if (response.statusCode >= 0x0100) throw Error(`CUPS IPP status 0x${response.statusCode.toString(16)}`);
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

function queueRequest(printer: string, operation: IppOperationId, attrs: IppAttribute[], data?: Buffer) {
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
  );
}

const jobAttributes = attr(IppTag.Keyword, 'requested-attributes', [
  'job-id', 'job-name', 'job-state', 'job-printer-uri',
]);

function jobsOnQueue(response: IppResponse, printer: string) {
  const suffix = '/' + encodeURIComponent(printer);
  return groups(response, IppTag.JobAttributes)
    .filter((job) => typeof job['job-printer-uri'] === 'string' && job['job-printer-uri'].endsWith(suffix));
}

export const cups: Queue = {
  async submit(printer, title, document, format) {
    const result = await queueRequest(
      printer,
      IppOperation.PrintJob,
      [
        attr(IppTag.NameWithoutLanguage, 'job-name', title),
        attr(IppTag.MimeMediaType, 'document-format', format),
      ],
      document,
    );
    if (result.statusCode >= 0x0400 && result.statusCode < 0x0600)
      throw new PrintRejected(`CUPS rejected the print job (IPP 0x${result.statusCode.toString(16)})`);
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
  async finished(printer) {
    const result = await queueRequest(printer, IppOperation.GetJobs, [
      attr(IppTag.Keyword, 'which-jobs', 'completed'),
      jobAttributes,
    ]);
    const finished = new Map<string, { id: number; status: string }>();
    for (const job of jobsOnQueue(result, printer)) {
      const { 'job-name': title, 'job-id': id, 'job-state': state } = job;
      if (typeof title === 'string' && typeof id === 'number' && typeof state === 'number' && state >= 7 && states[state])
        finished.set(title, { id, status: states[state] });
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
      return 'unknown';
    const job = jobsOnQueue(result, printer).find((g) => g['job-name'] === title);
    const id = job?.['job-id'],
      state = job?.['job-state'];
    if (typeof id !== 'number' || typeof state !== 'number' || (cupsId !== null && id !== cupsId))
      return 'unknown';
    if (cancel && state >= 3 && state <= 6) {
      groups(
        await queueRequest(printer, IppOperation.CancelJob, [attr(IppTag.Integer, 'job-id', id)]),
        IppTag.JobAttributes,
      );
      return 'cancellation requested';
    }
    return states[state] ?? 'unknown';
  },
};
