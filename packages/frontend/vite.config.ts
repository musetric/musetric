import { fileURLToPath } from 'node:url';
import { measureBuild } from '@musetric/measure/vite';
import { favicons } from '@musetric/script/faviconsPlugin';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';
import mkcert from 'vite-plugin-mkcert';

const measurePlugins = measureBuild(
  fileURLToPath(new URL('./src/index.tsx', import.meta.url)),
);

export default defineConfig({
  base: '/',
  mode: 'production',
  plugins: [
    react(),
    mkcert(),
    favicons({
      svgPath: fileURLToPath(new URL('./src/favicon.svg', import.meta.url)),
      name: 'Musetric',
    }),
    ...measurePlugins,
  ],
  envPrefix: ['VITE_', 'frontend'],
  resolve: {
    conditions: defaultClientConditions.concat('monorepo'),
  },
  worker: {
    format: 'es',
    plugins: () => measurePlugins,
  },
  build: {
    target: 'es2022',
    assetsDir: '',
    chunkSizeWarningLimit: 1024,
    rolldownOptions: {
      input: {
        index: 'index.html',
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3001,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'https://localhost:3000/',
        changeOrigin: true,
        secure: false,
        ws: true,
      },
    },
  },
});
