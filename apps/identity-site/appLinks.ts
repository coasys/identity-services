/**
 * The Coasys app of this environment, as `config/<env>.json` names it (`nativeApp`), and the two files that let a phone
 * bring the answer of `/email` to it: `assetlinks.json` (Android) and `apple-app-site-association` (iOS).
 */
export interface NativeApp {
  /** The name a person reads on `/email`. */
  name: string;
  /** The app's ids, on Android and iOS alike. */
  ids: string[];
  /** The SHA-256 fingerprints of the certificates that sign each id on Android, as `keytool` writes them. */
  androidCertificates: Record<string, string[]>;
  /** The Apple Developer Team ID, or null while nobody has given it. */
  appleTeamId: string | null;
}

/** The one address that a phone hands to the Coasys app. */
export const DONE = '/email/done';
export const ASSET_LINKS = '/.well-known/assetlinks.json';
export const APPLE_ASSOCIATION = '/.well-known/apple-app-site-association';

/**
 * The Coasys ID app (the phone that holds the master key), separate from `nativeApp` (the Coasys app
 * that receives `/email/done`). Android App Links for `/d` use `assetlinks.json`. iOS Universal Links
 * need the Apple Team ID, which stays empty until its owner gives it.
 */
export interface IdentityAppLinks {
  ids: string[];
  androidCertificates: Record<string, string[]>;
  /** The Apple Developer Team ID that signs it, or null while nobody has given it. */
  appleTeamId: string | null;
}

/** The pages that a phone hands to the Coasys ID app from a mail or another app, by whole path. */
const IDENTITY_PAGES = ['/d', '/d/', '/invite', '/invite/'];

const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

/**
 * The files to serve, by address, and what is missing for the rest. A file with a wrong value would be worse than none:
 * phones keep what they read for days. So a value that is not there leaves its file out, and one that cannot be right
 * stops the build.
 */
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

function checkPrints(label: string, ids: string[], androidCertificates: Record<string, string[]>): void {
  for (const [id, prints] of Object.entries(androidCertificates)) {
    if (!ids.includes(id)) throw new Error(`${label}: a certificate for ${id}, which is no app of this environment`);
    for (const print of prints)
      if (!FINGERPRINT.test(print))
        throw new Error(`${label}: "${print}" is no SHA-256 fingerprint (32 pairs of capital hex digits with colons)`);
  }
}

function statements(ids: string[], androidCertificates: Record<string, string[]>, missing: string[]) {
  const signed = ids.filter((id) => androidCertificates[id]?.length);
  for (const id of ids)
    if (!signed.includes(id)) missing.push(`${ASSET_LINKS}: no Android certificate fingerprint for ${id}`);
  return signed.map((id) => ({
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: id, sha256_cert_fingerprints: androidCertificates[id] },
  }));
}

export function appLinkFiles(
  { ids, androidCertificates, appleTeamId }: NativeApp,
  identityApp?: IdentityAppLinks,
): {
  files: Record<string, string>;
  missing: string[];
} {
  const files: Record<string, string> = {};
  const missing: string[] = [];
  checkPrints('nativeApp', ids, androidCertificates);
  const rows = statements(ids, androidCertificates, missing);
  if (identityApp) {
    checkPrints('identityApp', identityApp.ids, identityApp.androidCertificates);
    rows.push(...statements(identityApp.ids, identityApp.androidCertificates, missing));
  }
  if (rows.length) files[ASSET_LINKS] = json(rows);
  const details: { appIDs: string[]; components: { '/': string }[] }[] = [];
  const apple = (label: string, team: string | null, apps: string[], pages: string[], whose = ''): void => {
    if (!team) return void missing.push(`${APPLE_ASSOCIATION}: no Apple Team ID${whose}`);
    if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error(`${label}: "${team}" is no Apple Team ID`);
    details.push({ appIDs: apps.map((id) => `${team}.${id}`), components: pages.map((page) => ({ '/': page })) });
  };
  apple('nativeApp', appleTeamId, ids, [DONE]);
  if (identityApp) apple('identityApp', identityApp.appleTeamId, identityApp.ids, IDENTITY_PAGES, ` for ${identityApp.ids.join(', ')}`);
  if (details.length) files[APPLE_ASSOCIATION] = json({ applinks: { details } });
  return { files, missing };
}
