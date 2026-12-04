import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { nip5aManifest } from '@napplet/vite-plugin';

export default defineConfig({
  server: { cors: { origin: '*' } },
  build: {
    // Vite's module-preload polyfill calls `fetch`; one inlined entry needs no
    // preload graph, and NIP-5D napplet code has no ambient network authority.
    modulePreload: { polyfill: false },
  },
  plugins: [
    svelte(),
    // Produce one self-contained `/index.html` for NIP-5D `srcdoc` loading,
    // then content-address it with the NIP-5A tag/hash schema.
    nip5aManifest({
      nappletType: 'napplet-print-portal',
      title: 'Print Portal',
      description: 'Private PDF printing over ContextVM',
      requires: ['cvm', 'identity', 'outbox', 'fs'],
      optional: ['theme', 'storage', 'common'],
      artifactMode: 'single-file',
    }),
  ],
});
