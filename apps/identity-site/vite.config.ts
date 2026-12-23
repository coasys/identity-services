import path from 'node:path';

import { defineConfig } from 'vite';

import { endpoints } from './config/endpoints.mjs';
import { siteOutputs } from './site-build.ts';

const site = endpoints();

export default defineConfig({
  base: '/',
  plugins: [siteOutputs(site)],
  define: {
    // The development switch (`src/device.ts`) is compiled in only where tests need it: never in production or staging.
    __DEV_SWITCH__: JSON.stringify(site.env === 'development' || site.env === 'e2e'),
    __ENDPOINTS__: JSON.stringify({
      store: site.store,
      storeKey: site.storeKey,
      identityServices: site.identityServices,
      apps: site.apps,
    }),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // One script and one stylesheet per page, no inline preload helper, no inlined assets (the CSP allows no inline script).
    modulePreload: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: path.resolve('index.html'),
        connect: path.resolve('connect/index.html'),
        create: path.resolve('create/index.html'),
        restore: path.resolve('restore/index.html'),
        o: path.resolve('o/index.html'),
      },
    },
  },
});
