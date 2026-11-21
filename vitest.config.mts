import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';

const migrations = await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url)));

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Vouching: the identity store's test vouching key, seed sha256("test vouching key")
          VOUCH_SIGNING_KEY: '983db3eb86f708cc0c497c47fefa7e12ff3b0a3cebb63cda9f732884e55ae095',
          VOUCH_SECRET: 'test-vouch-secret-at-least-32-characters',
          VOUCH_STORE_CREDENTIAL: 'test-store-credential',
          VOUCH_ADMIN_TOKEN: 'test-vouch-admin-token',
          VOUCH_START_DELAY_MS: '200',
          EMAIL_SENDER: 'log',
          // Hosting index: a fixed test seed, a fake store, and the app origins the tests use
          INDEX_SIGNING_KEY: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
          STORE_URL: 'https://store.test',
          STORE_HEAD_KEYS: '',
          INDEX_APP_ORIGINS: 'https://app.coasys.test,https://coasys.test',
          CLOSED_BETA_FREE: 'true',
        },
      },
    }),
  ],
  test: {
    setupFiles: ['./src/test-setup.ts'],
  },
});
