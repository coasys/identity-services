import config from '../capacitor.config';

/** Hosts this dev build may claim. A release build names its own host. */
export const APP_LINK_HOSTS = ['dev.coasys.id'] as const;

/** The pages a link may open. Each asks the person before it does anything with the fragment. */
export const APP_LINK_PAGES = ['/d', '/invite'] as const;

/**
 * The scheme of this app, its id: how a page in the phone's browser opens it. iOS keeps an https link to the page's own
 * domain in the browser. Nobody owns a scheme, so any page or app can open this one: every page in `APP_LINK_PAGES` asks.
 */
export const APP_SCHEME = config.appId!;

/**
 * The bundled page for a link that opens the app, or undefined when this app does not take the link: an https app link
 * of the site, or the app's own scheme. The path is made here, and only the fragment is kept. A code that arrives as a
 * link is a browser's code (`screens/approve.ts`). `/invite` shows the host's address and asks; by the
 * scheme it takes a host only, no secret of an invite.
 * `?here=1`, of the scheme only, says that a browser on this phone waits: the page then uses other words.
 */
export function routeDeepLink(url: string): string | undefined {
  // Read as an address of a host that is none: engines do not agree on the parts of a scheme they do not know.
  const own = url.startsWith(`${APP_SCHEME}://`);
  let parsed: URL;
  try {
    parsed = new URL(own ? `https://app.invalid/${url.slice(APP_SCHEME.length + 3)}` : url);
  } catch {
    return undefined;
  }
  if (!own) {
    if (parsed.protocol !== 'https:') return undefined;
    if (!APP_LINK_HOSTS.includes(parsed.host as (typeof APP_LINK_HOSTS)[number])) return undefined;
  }
  const path = parsed.pathname.replace(/\/+$/, '') || '/';
  const page = APP_LINK_PAGES.find((known) => known === path);
  if (!page) return undefined;
  // Another app may have read what came by the scheme, so nothing of ours sends more than a host this way.
  if (own && page === '/invite' && [...new URLSearchParams(parsed.hash.slice(1)).keys()].join() !== 'host') return undefined;
  const here = own && parsed.searchParams.get('here') === '1' ? '?here=1' : '';
  return `${page}${here}${parsed.hash}`;
}
