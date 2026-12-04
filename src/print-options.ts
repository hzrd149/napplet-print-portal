// Per-job print settings. Pure and shared: the server reads each queue's
// capabilities from CUPS and checks every submitted value against them, and
// the napplet uses the same shapes and labels to offer only what the queue can
// do. Nothing free-form ever reaches CUPS.

/** A setting the queue supports, with its own default when it reports one. */
export interface Choice<T> {
  supported: T[];
  default: T | null;
}

export interface PrintCapabilities {
  /** Most copies one job may ask for; 1 when the queue cannot make copies. */
  copies: number;
  /** IPP media keywords such as `iso_a4_210x297mm`. */
  media: Choice<string>;
  sides: Choice<string>;
  /** `print-color-mode`: `color`, `monochrome`, … */
  color: Choice<string>;
  /** `orientation-requested`; only portrait (3) and landscape (4) are offered. */
  orientation: Choice<number>;
  /** `print-scaling`: `auto`, `auto-fit`, `fit`, `fill`, `none`. */
  scaling: Choice<string>;
  numberUp: Choice<number>;
  pageRanges: boolean;
  /** The queue accepts zero margins on every edge. */
  borderless: boolean;
}

/** A job's settings. A missing key leaves that setting to the queue. */
export interface PrintOptions {
  copies?: number;
  media?: string;
  sides?: string;
  color?: string;
  orientation?: number;
  scaling?: string;
  numberUp?: number;
  /** Page ranges as typed, such as `1-3, 5`. */
  pages?: string;
  borderless?: boolean;
}

/** Copies per job are capped here too: a quota counts jobs, not sheets. */
export const MAX_COPIES = 10;
const MAX_PAGE = 9999;
const MAX_RANGES = 32;

export const PORTRAIT = 3;
export const LANDSCAPE = 4;

export const NO_CAPABILITIES: PrintCapabilities = {
  copies: 1,
  media: { supported: [], default: null },
  sides: { supported: [], default: null },
  color: { supported: [], default: null },
  orientation: { supported: [], default: null },
  scaling: { supported: [], default: null },
  numberUp: { supported: [], default: null },
  pageRanges: false,
  borderless: false,
};

/** Parse `1-3, 5, 7-` style page ranges into ascending, non-overlapping pairs. */
export function parsePageRanges(text: string): [number, number][] {
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw Error('Enter pages such as 1-3, 5');
  if (parts.length > MAX_RANGES) throw Error(`At most ${MAX_RANGES} page ranges`);
  const ranges = parts.map((part): [number, number] => {
    const match = /^(\d{1,4})(?:\s*-\s*(\d{0,4}))?$/.exec(part);
    if (!match) throw Error(`"${part}" is not a page or page range`);
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : match[2] === '' ? MAX_PAGE : Number(match[2]);
    if (from < 1 || to < from) throw Error(`"${part}" is not a valid page range`);
    return [from, to];
  });
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++)
    if (ranges[i][0] <= ranges[i - 1][1]) throw Error('Page ranges overlap');
  return ranges;
}

/** Width and height in hundredths of a millimetre, from a self-describing media name. */
export function mediaSize(keyword: string): { x: number; y: number } | null {
  const match = /_(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)(mm|in)$/.exec(keyword);
  if (!match) return null;
  const scale = match[3] === 'mm' ? 100 : 2540;
  return { x: Math.round(Number(match[1]) * scale), y: Math.round(Number(match[2]) * scale) };
}

const MEDIA_CLASSES = new Set(['iso', 'jis', 'jpn', 'prc', 'roc', 'om']);

/** A readable name for an IPP media keyword: `iso_a4_210x297mm` → `A4 (210 × 297 mm)`. */
export function mediaLabel(keyword: string): string {
  const match = /^([a-z]+)_([a-z0-9.-]+)_(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)(mm|in)$/.exec(keyword);
  if (!match) return keyword;
  const [, group, name, w, h, unit] = match;
  const pretty = MEDIA_CLASSES.has(group)
    ? name.toUpperCase()
    : name
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
  return `${pretty} (${w} × ${h} ${unit === 'in' ? 'in' : 'mm'})`;
}

export const SIDES_LABELS: Record<string, string> = {
  'one-sided': 'One-sided',
  'two-sided-long-edge': 'Two-sided, flip on long edge',
  'two-sided-short-edge': 'Two-sided, flip on short edge',
};

export const COLOR_LABELS: Record<string, string> = {
  color: 'Colour',
  monochrome: 'Black and white',
  'process-monochrome': 'Black and white (process)',
  auto: 'Automatic',
  'bi-level': 'Black and white, no grey',
};

export const SCALING_LABELS: Record<string, string> = {
  auto: 'Automatic',
  'auto-fit': 'Shrink only if too large',
  fit: 'Fit to printable area',
  fill: 'Fill the page (may crop)',
  none: 'Actual size',
};

export const ORIENTATION_LABELS: Record<number, string> = {
  [PORTRAIT]: 'Portrait',
  [LANDSCAPE]: 'Landscape',
};

function pick<T>(name: string, value: T | undefined, choice: Choice<T>) {
  if (value === undefined) return undefined;
  if (!choice.supported.includes(value)) throw Error(`This printer does not support that ${name}`);
  return value;
}

/**
 * Check `options` against what the queue supports and return them in a fixed
 * key order, so two submissions of the same job compare equal as JSON.
 */
export function checkOptions(options: PrintOptions, caps: PrintCapabilities): PrintOptions {
  const out: PrintOptions = {};
  if (options.copies !== undefined) {
    const max = Math.min(caps.copies, MAX_COPIES);
    if (!Number.isInteger(options.copies) || options.copies < 1 || options.copies > max)
      throw Error(`Copies must be between 1 and ${max}`);
    if (options.copies > 1) out.copies = options.copies;
  }
  out.media = pick('paper size', options.media, caps.media);
  out.sides = pick('duplex setting', options.sides, caps.sides);
  out.color = pick('colour mode', options.color, caps.color);
  out.orientation = pick('orientation', options.orientation, caps.orientation);
  out.scaling = pick('scaling', options.scaling, caps.scaling);
  out.numberUp = pick('pages per sheet', options.numberUp, caps.numberUp);
  if (options.pages?.trim()) {
    if (!caps.pageRanges) throw Error('This printer does not support page ranges');
    out.pages = parsePageRanges(options.pages)
      .map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`))
      .join(',');
  }
  if (options.borderless) {
    if (!caps.borderless) throw Error('This printer cannot print borderless');
    const media = out.media ?? caps.media.default;
    if (!media || !mediaSize(media)) throw Error('Choose a paper size to print borderless');
    out.media = media;
    out.borderless = true;
  }
  for (const k of Object.keys(out) as (keyof PrintOptions)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** The queue's own defaults, limited to values it also lists as supported. */
export function defaultOptions(caps: PrintCapabilities): PrintOptions {
  const own = <T>(c: Choice<T>) => (c.default !== null && c.supported.includes(c.default) ? c.default : undefined);
  const out: PrintOptions = {
    copies: 1,
    media: own(caps.media),
    sides: own(caps.sides),
    color: own(caps.color),
    orientation: own(caps.orientation),
    scaling: own(caps.scaling),
    numberUp: own(caps.numberUp),
  };
  for (const k of Object.keys(out) as (keyof PrintOptions)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** A short line describing non-default settings, for the jobs list. */
export function describeOptions(options: PrintOptions): string {
  const parts: string[] = [];
  if (options.copies && options.copies > 1) parts.push(`${options.copies} copies`);
  if (options.pages) parts.push(`pages ${options.pages}`);
  if (options.media) parts.push(mediaLabel(options.media).replace(/ \(.*\)$/, ''));
  if (options.sides && options.sides !== 'one-sided') parts.push('two-sided');
  if (options.color === 'monochrome') parts.push('black and white');
  if (options.numberUp && options.numberUp > 1) parts.push(`${options.numberUp} per sheet`);
  if (options.borderless) parts.push('borderless');
  return parts.join(' · ');
}
