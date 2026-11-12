import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 4173,
  },
  worker: {
    // The hand-tracking worker is a module worker in dev; keep it one in
    // production so MediaPipe loads its ES-module WASM build in both.
    format: 'es',
  },
});
