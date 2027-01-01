import { readFileSync } from 'node:fs';
import path from 'node:path';

const ENVS = ['production', 'staging', 'development', 'e2e'];
/** Where an app that `apps` does not list may ask, after a warning, and where an app or `connectExtra` may use `http`
 * on this computer. Never where people keep a real identity. */
const UNLISTED_APPS_IN = ['development', 'e2e'];

/**
 * The endpoints this build serves: `config/<COASYS_ENV>.json`, `staging` when unset (a developer's
 * build must never point at production). The store's head key is deployment data, not source:
 * `COASYS_STORE_KEY` supplies it for `production`, `staging` and `development`; `e2e` carries its own.
 * Each value is one place: the auth domain, the store, the apps that may connect (origin → name),
 * the Pages project and branch. The identity services (the email check) are served at
 * `<identityServices>/api`; `identityServices` is the auth domain unless the file names another. `captchaPage`
 * is the origin of the captcha's page, never the site's own. `exampleHost` is a host that "Add a host" may offer. `nativeApp` is the
 * phone's Coasys app of this environment (`appLinks.ts`): a value that is not known yet stays empty there, never made up. The `e2e` build may take them from `COASYS_E2E_ENDPOINTS`, for ports chosen at run time.
 */
export function endpoints(env = process.env.COASYS_ENV ?? 'staging', storeKey = process.env.COASYS_STORE_KEY) {
  if (!ENVS.includes(env)) throw new Error(`COASYS_ENV must be one of ${ENVS.join(', ')}, got "${env}"`);
  const file = JSON.parse(readFileSync(path.resolve(import.meta.dirname, `${env}.json`), 'utf8'));
  // The live suite (a suite outside this repository) serves the site beside real programs on ports it picks at run
  // time: it names them in `COASYS_E2E_ENDPOINTS` (JSON, the same fields as the file). Only `e2e` reads it.
  const live = env === 'e2e' && process.env.COASYS_E2E_ENDPOINTS ? JSON.parse(process.env.COASYS_E2E_ENDPOINTS) : {};
  const result = {
    connectExtra: [],
    apps: {},
    unlistedApps: false,
    ...file,
    ...live,
    env,
    storeKey: live.storeKey ?? file.storeKey ?? storeKey,
  };
  result.identityServices ??= result.authDomain;
  if (result.unlistedApps && !UNLISTED_APPS_IN.includes(env)) {
    throw new Error(`unlistedApps is only for ${UNLISTED_APPS_IN.join(' and ')}`);
  }
  const { origin } = new URL(result.captchaPage);
  if (origin !== result.captchaPage || origin === result.authDomain) {
    throw new Error("captchaPage must be an exact origin that is not the site's own");
  }
  if (!result.storeKey?.startsWith('did:key:')) {
    throw new Error("COASYS_STORE_KEY must name the store's head key as a did:key");
  }
  checkApps(result);
  return result;
}

const LOOPBACK = ['127.0.0.1', '[::1]', 'localhost'];

/**
 * Each app is an exact `https` origin (`http` on this computer in `development` and `e2e`), each of its callbacks stays
 * on that origin, and only those two builds add `connectExtra` sources.
 */
export function checkApps({ env, apps, connectExtra }) {
  const local = UNLISTED_APPS_IN.includes(env);
  if (connectExtra.length && !local) throw new Error(`connectExtra is only for ${UNLISTED_APPS_IN.join(' and ')}`);
  for (const [origin, entry] of Object.entries(apps)) {
    const url = URL.canParse(origin) ? new URL(origin) : undefined;
    const plain = local && url?.protocol === 'http:' && LOOPBACK.includes(url.hostname);
    if (url?.origin !== origin || (url.protocol !== 'https:' && !plain)) {
      throw new Error(`apps: "${origin}" must be an exact https origin (http only on this computer, in development and e2e)`);
    }
    const away = (typeof entry === 'string' ? [] : (entry.callbacks ?? [])).find((p) => new URL(p, origin).origin !== origin);
    if (away !== undefined) throw new Error(`apps: callback "${away}" of "${origin}" must stay on its origin`);
  }
}
