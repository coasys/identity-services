import { readFileSync } from 'node:fs';
import path from 'node:path';

const ENVS = ['production', 'staging', 'development', 'e2e'];
/** Where an app that `apps` does not list may ask, after a warning. Never where people keep a real identity. */
const UNLISTED_APPS_IN = ['development', 'e2e'];

/** An app's own address scheme is its id (RFC 8252, 7.1). A web scheme here would make a link that opens a page. */
const APP_SCHEME = /^[a-z][a-z0-9]*(\.[a-z0-9]+)+$/;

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
  // `appScheme`: what opens the Coasys ID app of this environment from a page (`src/appLink.ts`). Absent where there is no app yet.
  if (result.appScheme !== undefined && !APP_SCHEME.test(result.appScheme)) {
    throw new Error('appScheme must be the id of the app, like org.example.app');
  }
  if (!result.storeKey?.startsWith('did:key:')) {
    throw new Error("COASYS_STORE_KEY must name the store's head key as a did:key");
  }
  return result;
}
