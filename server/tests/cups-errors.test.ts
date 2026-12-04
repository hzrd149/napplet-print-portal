import { expect, test } from 'bun:test';
import { IppStatusCode, IppTag } from '@pnosolutions/ipp-core';
import { describeStatus, jobReason } from '../src/cups.ts';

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
