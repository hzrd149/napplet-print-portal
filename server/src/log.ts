// Leveled, one-line terminal logs: `<time> <LEVEL> <event> key=value ...`.
import { npub, shortKey } from '../../src/names.ts';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 } as const;
export type Level = keyof typeof LEVELS;
type Fields = Record<string, unknown>;

/** `LOG_LEVEL` (shared with the ContextVM SDK); quiet under `bun test` unless set. */
export function levelFrom(env: Record<string, string | undefined> = process.env): Level {
  const wanted = env.LOG_LEVEL?.toLowerCase();
  if (wanted && wanted in LEVELS) return wanted as Level;
  return env.NODE_ENV === 'test' ? 'silent' : 'info';
}

let threshold = LEVELS[levelFrom()];
export function setLevel(level: Level) {
  threshold = LEVELS[level];
}

function value(v: unknown): string {
  if (v instanceof Error) return value(v.message);
  const text = typeof v === 'string' ? v : JSON.stringify(v) ?? String(v);
  // Objects stay readable JSON; only values with spaces (or that look quoted) get quoted.
  return text && !/\s/.test(text) && !text.startsWith('"') ? text : JSON.stringify(text);
}

/** One log line, without the trailing newline. Exported for tests. */
export function format(level: Level, event: string, fields: Fields = {}, now = new Date()) {
  const parts = [now.toISOString(), level.toUpperCase().padEnd(5), event];
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) parts.push(`${k}=${value(v)}`);
  return parts.join(' ');
}

function write(level: Level, event: string, fields?: Fields) {
  if (LEVELS[level] < threshold) return;
  const line = format(level, event, fields);
  if (LEVELS[level] >= LEVELS.warn) console.error(line);
  else console.log(line);
  // A stack trace only helps for unexpected failures; print it when asked for detail.
  if (threshold <= LEVELS.debug)
    for (const v of Object.values(fields ?? {})) if (v instanceof Error && v.stack) console.error(v.stack);
}

export const log = {
  debug: (event: string, fields?: Fields) => write('debug', event, fields),
  info: (event: string, fields?: Fields) => write('info', event, fields),
  warn: (event: string, fields?: Fields) => write('warn', event, fields),
  error: (event: string, fields?: Fields) => write('error', event, fields),
};

/** A short npub that still matches what the napplet shows for the account. */
export const who = (pubkey: string) => shortKey(npub(pubkey));
