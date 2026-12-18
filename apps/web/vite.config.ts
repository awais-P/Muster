import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Fixed port (5173/5174 are used by other local projects). Fails loudly instead of drifting.
    port: 5180,
    strictPort: true,
    // Same-origin API in dev: the refresh cookie stays SameSite=Strict and no CORS is needed.
    proxy: { '/api': 'http://localhost:8787', '/socket.io': { target: 'http://localhost:8787', ws: true } },
  },
  build: { target: 'es2022', sourcemap: false, cssMinify: true },
});
