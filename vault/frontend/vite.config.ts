import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/vault/',
  // Keep the standalone Vault build independent of the website's Tailwind config.
  css: { postcss: { plugins: [] } },
  build: { sourcemap: false },
});
