/**
 * The NAP domains this napplet asks the shell for. The manifest's `requires`
 * and `optional` lists (vite.config.ts) and the unsupported-shell notice
 * (ui/App.svelte) both read these. Pure: no `@napplet/sdk` imports.
 */
export interface Nap {
  domain: string;
  name: string;
  /** What the napplet uses it for; for optional domains, also what happens without it. */
  use: string;
}

/** Without any of these the napplet cannot sign in or print. */
export const REQUIRED_NAPS: readonly Nap[] = [
  { domain: 'identity', name: 'NAP-IDENTITY', use: 'Reads which Nostr account you are signed in to the shell with.' },
  { domain: 'outbox', name: 'NAP-OUTBOX', use: "Publishes your signed login proof to the print server's relays." },
  { domain: 'cvm', name: 'NAP-CVM', use: 'Talks to the print server over ContextVM.' },
];

/** The napplet works without these, with the stated fallback. */
export const OPTIONAL_NAPS: readonly Nap[] = [
  { domain: 'fs', name: 'NAP-FS', use: "Opens files through the shell. Without it, the browser's file picker is used." },
  { domain: 'theme', name: 'NAP-THEME', use: "Follows the shell's colors. Without it, the default look is used." },
  { domain: 'storage', name: 'NAP-STORAGE', use: 'Remembers recently used print servers. Without it, they are forgotten.' },
  { domain: 'common', name: 'NAP-COMMON', use: 'Shows profile names. Without it, shortened keys are shown.' },
  {
    domain: 'upload',
    name: 'NAP-UPLOAD',
    use: "Prints files over 2 MiB by uploading them encrypted to the shell's file host. Without it, files are limited to 2 MiB.",
  },
  { domain: 'intent', name: 'NAP-INTENT', use: 'Opens a print server from a link. Without it, paste the address instead.' },
];

export const domains = (naps: readonly Nap[]) => naps.map((nap) => nap.domain);
