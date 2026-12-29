/** Chromium release that added WebCrypto Ed25519. Android System WebView uses the same number. */
export const MIN_WEBVIEW = 137;

export const WEBVIEW_TITLE = 'Update Android System WebView';

const LINES = [
  "This phone's WebView is too old for Coasys ID.",
  'Coasys ID needs Android System WebView 137 or newer.',
  "Open Google Play, search for 'Android System WebView' and update it, then open Coasys ID again.",
];

/** Phone routes that make or use a key. The visitor home is not one of them. */
const PHONE_ROUTES = ['/create', '/restore', '/d', '/connect', '/me', '/invite'];

export interface OldWebView {
  title: string;
  lines: string[];
  /** The `Chrome/<version>` token, or null when the user agent has none. */
  version: string | null;
}

/** `Chrome/<version>` from a WebView user agent. Null when the token is absent. */
export function chromeVersion(userAgent: string): string | null {
  const match = /Chrome\/(\d+(?:\.\d+)*)/.exec(userAgent);
  return match ? match[1] : null;
}

/**
 * The page to show when this WebView cannot make an Ed25519 key.
 * `ed25519` is the feature result (`generateKey` succeeded). A working feature returns null.
 * The user agent only supplies the version line.
 */
export function oldWebViewPage(userAgent: string, ed25519: boolean): OldWebView | null {
  if (ed25519) return null;
  const version = chromeVersion(userAgent);
  const found = version ? `This WebView reports Chrome/${version}.` : 'This WebView did not report a Chrome version.';
  return { title: WEBVIEW_TITLE, lines: [...LINES, found], version };
}

/** True for a phone route, with or without a trailing slash. */
export function isPhoneRoute(pathname: string): boolean {
  const path = pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '') || '/';
  return PHONE_ROUTES.includes(path);
}

/**
 * Query the local server reads before it will serve the site's script on a phone route.
 * The first document of those routes is `webview-gate/index.html`, which has no site script.
 * `trusted-types 'none'` forbids the shell from inserting that script itself, and a sibling
 * module does not wait for this module's top-level await.
 */
export const APP_PASS = 'coasys_app';

/** True when `search` (with or without `?`) carries the pass query. */
export function hasAppPass(search: string): boolean {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  return params.get(APP_PASS) === '1';
}

/** The same path and hash, with the pass query set. */
export function withAppPass(pathWithOptionalQueryAndHash: string): string {
  const hashAt = pathWithOptionalQueryAndHash.indexOf('#');
  const hash = hashAt >= 0 ? pathWithOptionalQueryAndHash.slice(hashAt) : '';
  const before = hashAt >= 0 ? pathWithOptionalQueryAndHash.slice(0, hashAt) : pathWithOptionalQueryAndHash;
  const queryAt = before.indexOf('?');
  const path = queryAt >= 0 ? before.slice(0, queryAt) : before;
  const params = new URLSearchParams(queryAt >= 0 ? before.slice(queryAt + 1) : '');
  params.set(APP_PASS, '1');
  return `${path}?${params.toString()}${hash}`;
}

/** Draws the update page into `#app` (or `body`). Text only. `reload` is the Try again button. */
export function showOldWebView(page: OldWebView, reload: () => void, doc: Document = document): void {
  const root = doc.getElementById('app') ?? doc.body;
  const heading = doc.createElement('h1');
  heading.textContent = page.title;
  const parts: HTMLElement[] = [heading];
  for (const line of page.lines) {
    const paragraph = doc.createElement('p');
    paragraph.textContent = line;
    parts.push(paragraph);
  }
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'btn main';
  button.textContent = 'Try again';
  button.addEventListener('click', () => reload());
  const actions = doc.createElement('div');
  actions.className = 'acts';
  actions.append(button);
  parts.push(actions);
  root.replaceChildren(...parts);
  doc.title = `${page.title} · Coasys ID`;
}
