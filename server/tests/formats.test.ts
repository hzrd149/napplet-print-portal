import { expect, test } from 'bun:test';
import { describe, FORMATS, sniffFormat } from '../../src/formats.ts';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? Array.from(new TextEncoder().encode(p)) : p)));

test('sniffs formats from magic bytes, not names', () => {
  expect(sniffFormat(bytes('%PDF-1.7\n'))).toBe('application/pdf');
  expect(sniffFormat(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
  expect(sniffFormat(bytes([0x89], 'PNG\r\n\x1a\n', [0, 0]))).toBe('image/png');
  expect(sniffFormat(bytes('GIF89a'))).toBe('image/gif');
  expect(sniffFormat(bytes('II*\0'))).toBe('image/tiff');
  expect(sniffFormat(bytes('MM\0*'))).toBe('image/tiff');
  expect(sniffFormat(bytes('%!PS-Adobe-3.0\n'))).toBe('application/postscript');
  expect(sniffFormat(bytes('Grüße\r\n\tline\fnext page\n'))).toBe('text/plain');
});

test('rejects binary, control characters and invalid UTF-8', () => {
  expect(sniffFormat(new Uint8Array())).toBeNull();
  expect(sniffFormat(bytes([0, 1, 2, 3]))).toBeNull();
  expect(sniffFormat(bytes('text with escape \x1b[1m'))).toBeNull();
  expect(sniffFormat(bytes([0xc3, 0x28]))).toBeNull();
  expect(sniffFormat(bytes('PK\x03\x04'))).toBeNull();
});

test('describes format lists for messages', () => {
  expect(describe(['application/pdf'])).toBe('PDF');
  expect(describe(['application/pdf', 'image/png', 'text/plain'])).toBe('PDF, PNG image or Plain text');
  expect(new Set(FORMATS.map((f) => f.mime)).size).toBe(FORMATS.length);
});
