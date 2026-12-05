// Print settings as rows of a holo panel: each row shows one setting and steps
// through only the values the queue reports. Pure, so it is unit-tested.
import {
  COLOR_LABELS,
  MAX_COPIES,
  ORIENTATION_LABELS,
  SCALING_LABELS,
  SIDES_LABELS,
  mediaLabel,
  type Choice,
  type PrintCapabilities,
  type PrintOptions,
} from '../../napplet/src/print-options.js';

export interface OptionRow {
  key: keyof PrintOptions;
  label: string;
  value: string;
  /** Step to the previous (-1) or next (+1) value; null when the row is not stepped. */
  step: ((dir: 1 | -1) => PrintOptions) | null;
}

const DEFAULT = 'Printer default';
const short = (label: string) => label.replace(/ \(.*\)$/, '');

function cycle<T>(options: PrintOptions, key: keyof PrintOptions, choice: Choice<T>, dir: 1 | -1): PrintOptions {
  const values: (T | undefined)[] = [undefined, ...choice.supported];
  const current = values.indexOf(options[key] as T | undefined);
  const next = values[(current + dir + values.length) % values.length];
  const out = { ...options };
  if (next === undefined) delete out[key];
  else (out as Record<string, unknown>)[key] = next;
  return out;
}

function choiceRow<T>(
  options: PrintOptions,
  key: keyof PrintOptions,
  label: string,
  choice: Choice<T>,
  name: (value: T) => string,
): OptionRow | null {
  if (choice.supported.length < 2 && !(choice.supported.length === 1 && choice.default === null)) return null;
  const value = options[key] as T | undefined;
  return {
    key,
    label,
    value: value === undefined ? DEFAULT : name(value),
    step: (dir) => cycle(options, key, choice, dir),
  };
}

export function optionRows(caps: PrintCapabilities | null | undefined, options: PrintOptions): OptionRow[] {
  if (!caps) return [];
  const rows: (OptionRow | null)[] = [];
  const maxCopies = Math.min(caps.copies, MAX_COPIES);
  if (maxCopies > 1)
    rows.push({
      key: 'copies',
      label: 'Copies',
      value: String(options.copies ?? 1),
      step: (dir) => {
        const copies = Math.min(maxCopies, Math.max(1, (options.copies ?? 1) + dir));
        return { ...options, copies };
      },
    });
  rows.push(choiceRow(options, 'media', 'Paper', caps.media, (m) => short(mediaLabel(m))));
  rows.push(choiceRow(options, 'sides', 'Sides', caps.sides, (s) => short(SIDES_LABELS[s] ?? s).replace('Two-sided, flip on', 'Duplex,')));
  rows.push(choiceRow(options, 'color', 'Color', caps.color, (c) => COLOR_LABELS[c] ?? c));
  rows.push(choiceRow(options, 'orientation', 'Orient', caps.orientation, (o) => ORIENTATION_LABELS[o] ?? String(o)));
  rows.push(choiceRow(options, 'scaling', 'Scaling', caps.scaling, (s) => SCALING_LABELS[s] ?? s));
  rows.push(choiceRow(options, 'numberUp', 'Per sheet', caps.numberUp, (n) => `${n} page${n === 1 ? '' : 's'}`));
  if (caps.pageRanges) rows.push({ key: 'pages', label: 'Pages', value: options.pages?.trim() || 'All', step: null });
  if (caps.borderless)
    rows.push({
      key: 'borderless',
      label: 'Borderless',
      value: options.borderless ? 'On' : 'Off',
      step: () => {
        const out = { ...options };
        if (out.borderless) delete out.borderless;
        else out.borderless = true;
        return out;
      },
    });
  return rows.filter((r): r is OptionRow => !!r);
}

/** Apply one keypad key to a page-range string. */
export function typePages(current: string, key: string): string {
  if (key === 'clear') return '';
  if (key === 'back') return current.slice(0, -1);
  if (!/^[0-9,-]$/.test(key) || current.length >= 60) return current;
  return current + key;
}
