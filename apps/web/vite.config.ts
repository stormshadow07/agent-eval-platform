import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// `make dev`: the API runs on :3000, the SPA on :5173. In Docker, nginx does the same proxying.
export default defineConfig({
  plugins: [vue()],
  server: { port: 5173, proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:3000', changeOrigin: true } } },
});
