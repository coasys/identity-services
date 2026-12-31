import { applyD1Migrations, env } from 'cloudflare:test';

// Build the test database from the committed migrations, once per test file.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
