import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ plugins: [react()], base: '/vault/', css: { postcss: { plugins: [] } }, resolve: { dedupe: ['react', 'react-dom'] }, build: { sourcemap: false }, server: { host: '127.0.0.1' } });
