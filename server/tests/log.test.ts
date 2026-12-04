import { expect, test } from 'bun:test';
import { IppStatusCode, IppTag } from '@pnosolutions/ipp-core';
import { format, levelFrom } from '../src/log.ts';
import { describeStatus, jobReason } from '../src/cups.ts';

test('log lines are one event with quoted values where needed', () => {
  const at = new Date('2026-12-04T12:00:00.000Z');
  expect(format('warn', 'job.rejected', { printer: 'office', error: Error('Out of paper'), skip: undefined }, at)).toBe(
    '2026-12-04T12:00:00.000Z WARN  job.rejected printer=office error="Out of paper"',
  );
  expect(format('info', 'job.accepted', { options: { copies: 2 } }, at)).toBe(
    '2026-12-04T12:00:00.000Z INFO  job.accepted options={"copies":2}',
  );
});

test('LOG_LEVEL picks the level; tests stay quiet unless asked', () => {
  expect(levelFrom({ LOG_LEVEL: 'DEBUG' })).toBe('debug');
  expect(levelFrom({ LOG_LEVEL: 'nonsense' })).toBe('info');
  expect(levelFrom({ NODE_ENV: 'test' })).toBe('silent');
  expect(levelFrom({ NODE_ENV: 'test', LOG_LEVEL: 'warn' })).toBe('warn');
});

test('IPP errors name the status and carry the CUPS message', () => {
  const message = { tag: IppTag.TextWithoutLanguage, name: 'status-message', value: 'Unsupported document-format' };
  expect(
    describeStatus({
      version: { major: 2, minor: 0 },
      statusCode: IppStatusCode.ClientErrorDocumentFormatNotSupported,
      requestId: 1,
      groups: [{ tag: IppTag.OperationAttributes, attributes: [message] }],
    } as never),
  ).toBe('client-error-document-format-not-supported (0x040a): Unsupported document-format');
});

test('job reasons prefer the printer message and skip routine states', () => {
  expect(jobReason({ 'job-printer-state-message': 'Media empty', 'job-state-reasons': 'none' }, 6)).toBe('Media empty');
  expect(jobReason({ 'job-state-reasons': ['job-canceled-by-user', 'none'] }, 7)).toBe('job-canceled-by-user');
  expect(jobReason({ 'job-state-reasons': 'job-completed-successfully' }, 9)).toBeNull();
  expect(jobReason({ 'job-state-reasons': 'none' }, 8)).toBeNull();
});
