import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/',
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      // changeOrigin MUST stay false so Host matches browser Origin for Hono CSRF protection
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: false,
      },
      '/healthz': {
        target: 'http://localhost:3000',
        changeOrigin: false,
      },
      '/readyz': {
        target: 'http://localhost:3000',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/react-router') ||
            id.includes('node_modules/@remix-run/')
          ) {
            return 'react';
          }
          if (id.includes('node_modules/@tiptap/') || id.includes('node_modules/prosemirror-')) {
            return 'tiptap';
          }
          return undefined;
        },
      },
    },
  },
});
