import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Workspace packages (@rdnext/*) are TypeScript sources outside this folder: allow the dev server to read them.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, fs: { allow: ['../..'] } },
  build: { target: 'es2022', sourcemap: true },
});
