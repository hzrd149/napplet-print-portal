import { themeGet, themeOnChanged, type Theme } from '@napplet/sdk';
import { buildXpThemeVariables, isXpThemeHex, type XpThemeVariables } from './xp-theme.js';

/*
 * Authentic Luna is the stylesheet default, so nothing is written until the
 * shell sends a complete `#rrggbb` theme; a malformed one removes our inline
 * values again.
 */
let managed: string[] = [];

function apply(values: XpThemeVariables): void {
  const root = document.documentElement;
  for (const name of managed) if (!(name in values)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(values)) root.style.setProperty(name, value);
  managed = Object.keys(values);
  root.dataset.xpTheme = values['color-scheme'] === 'dark' ? 'dark' : 'light';
}

function variablesFor(theme: Theme): XpThemeVariables {
  const values: XpThemeVariables = {};
  const font = theme.fonts?.body?.name;
  if (typeof font === 'string' && font.trim())
    values['--xp-font-body'] = `${font}, Arial, "Pixelated MS Sans Serif", sans-serif`;
  const { background, text, primary } = theme.colors ?? {};
  const hex = (c: unknown): c is string => typeof c === 'string' && isXpThemeHex(c);
  if (hex(background) && hex(text) && hex(primary))
    Object.assign(values, buildXpThemeVariables({ background, text, primary }));
  return values;
}

/** Follow the shell theme in XP colours. Call only when the theme domain is present. */
export function installXpTheme(): () => void {
  const update = (theme: Theme) => apply(variablesFor(theme));
  themeGet()
    .then(update)
    .catch(() => {});
  try {
    const sub = themeOnChanged(update);
    return () => sub.close();
  } catch {
    return () => {};
  }
}
