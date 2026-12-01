import { defineConfig } from 'vite';

export default defineConfig({
  // InfoView ships Tachyons CSS containing a legacy IE declaration.
  css: { lightningcss: { errorRecovery: true } },
});
