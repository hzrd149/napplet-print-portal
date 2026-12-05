import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vite';

// WebXR needs a secure context: a headset on the LAN only gets one over
// HTTPS, so `VR_HTTPS=1 bun run dev:vr` serves a self-signed certificate.
export default defineConfig({
  plugins: process.env.VR_HTTPS ? [basicSsl()] : [],
  server: {
    port: Number(process.env.VR_PORT ?? 5180),
    // The shared protocol modules live in ../napplet/src.
    fs: { allow: ['..'] },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  // A relative base lets the build be hosted under any path (an nsite, a subdirectory).
  base: './',
});
