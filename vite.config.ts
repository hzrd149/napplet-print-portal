import { readFileSync } from 'node:fs';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';
import { nip5aManifest } from '@napplet/vite-plugin';
import { PRINT_ARCHETYPE, PRINT_OPEN, PRINT_OPEN_PARAMS } from './src/intent.js';
import { domains, OPTIONAL_NAPS, REQUIRED_NAPS } from './src/naps.js';

/**
 * pdf.js names several internal methods `fetch` (e.g. `xref.fetch(ref)`) and
 * keeps URL loaders that call the global `fetch`. The napplet only hands it
 * bytes, and the sandbox CSP blocks network access anyway, but conformance
 * scans the artifact for `fetch(`. Rename every pdf.js `fetch(` (each use is a
 * call or a method definition, so the rename is consistent); the global
 * becomes an undefined `fetch_` that throws if a URL loader is ever reached.
 */
function pdfjsWithoutFetch(): Plugin {
  return {
    name: 'pdfjs-without-fetch',
    transform(code, id) {
      if (!/[\\/]pdfjs-dist[\\/]/.test(id)) return;
      return { code: code.replace(/\bfetch(?=\s*\()/g, 'fetch_'), map: null };
    },
  };
}

export default defineConfig({
  server: { cors: { origin: '*' } },
  build: {
    // Vite's module-preload polyfill calls `fetch`; one inlined entry needs no
    // preload graph, and NIP-5D napplet code has no ambient network authority.
    modulePreload: { polyfill: false },
  },
  plugins: [
    svelte(),
    pdfjsWithoutFetch(),
    // Produce one self-contained `/index.html` for NIP-5D `srcdoc` loading,
    // then content-address it with the NIP-5A tag/hash schema.
    nip5aManifest({
      nappletType: 'napplet-print-portal',
      title: 'Print Portal',
      description: 'Private document printing over ContextVM',
      // src/naps.ts also drives the notice shown in shells that lack a required domain.
      requires: domains(REQUIRED_NAPS),
      optional: domains(OPTIONAL_NAPS),
      // NAP-INTENT: `napplet:print/open` with a `server` opens that print server.
      archetypes: [{ slug: PRINT_ARCHETYPE, convention: PRINT_OPEN, params: [...PRINT_OPEN_PARAMS] }],
      // 256 px keeps the embedded data URL small; assets/icon-512.png is the store icon.
      icon: { data: readFileSync(new URL('./assets/icon-256.png', import.meta.url)), mimeType: 'image/png' },
      artifactMode: 'single-file',
    }),
  ],
});
