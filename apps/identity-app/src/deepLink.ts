/** Hosts this dev build may claim. A release build names its own host. */
export const APP_LINK_HOSTS = ['dev.coasys.id'] as const;

/** The pages a link may open. Each asks the person before it does anything with the fragment. */
export const APP_LINK_PAGES = ['/d', '/invite'] as const;

/**
 * The bundled page for an https app link, or undefined when this app does not take the link.
 * The fragment stays on the path. `approvePage.ts` reads `window.location.href`, and a code that
 * arrives as a link is a browser's code (`screens/approve.ts`). `/invite` shows the host's address and asks.
 */
export function routeDeepLink(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:') return undefined;
  if (!APP_LINK_HOSTS.includes(parsed.host as (typeof APP_LINK_HOSTS)[number])) return undefined;
  const path = parsed.pathname.replace(/\/+$/, '') || '/';
  const page = APP_LINK_PAGES.find((known) => known === path);
  return page && `${page}${parsed.hash}`;
}
