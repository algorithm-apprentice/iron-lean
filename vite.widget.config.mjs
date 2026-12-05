import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist-widget',
    lib: {
      entry: fileURLToPath(new URL('./src/widget-sandbox.mjs', import.meta.url)),
      formats: ['es'],
      fileName: () => 'sandbox.js',
    },
    rolldownOptions: {
      external: ['@leanprover/infoview', 'react', 'react-dom', 'react/jsx-runtime'],
    },
  },
});
