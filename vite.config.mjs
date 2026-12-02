import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  // InfoView ships Tachyons CSS containing a legacy IE declaration.
  css: { lightningcss: { errorRecovery: true } },
  build: {
    rolldownOptions: {
      input: ['index.html', 'infoview.html'].map((file) =>
        fileURLToPath(new URL(file, import.meta.url)),
      ),
    },
  },
});
