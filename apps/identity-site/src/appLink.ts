import { offersIdentityPages } from './device';

/**
 * The way from a page in a phone's browser to the Coasys ID app on the same phone. iOS keeps a link to a page's own
 * domain in the browser, so the app has an address scheme of its own: `<app id>://d#…` and `<app id>://invite#…`, the
 * same links as in the QR codes.
 *
 * Nobody owns a scheme: another app can register it and get the link, and any page can open the app with a link of its
 * own. So a link carries nothing that is worth taking (public keys and a nonce, or a host's address), and both ends
 * check as they do for a QR code: the app asks the person first, the browser names the identity and shows the code that
 * the person types.
 */
export interface PhoneApp {
  /** Brings the app to the front as the person left it. */
  open: string;
  /** Opens a link of this site (`/d#…`, `/invite#…`) in the app. `here`: this very browser asks, and waits for the answer. */
  link(link: string, here: boolean): string;
}

/** The query that says to the app's page that a browser on the same phone waits. It changes words only. */
export const HERE = 'here';

export const isHere = (search: string): boolean => new URLSearchParams(search).get(HERE) === '1';

/**
 * The app, where a page can lead to it: a phone's browser, on this site itself. Inside the app the origin is another
 * one, and so there is no way from the app to the app.
 */
export function phoneApp(
  { site, appScheme }: { site: string; appScheme?: string },
  win: Window = window,
): PhoneApp | undefined {
  if (!appScheme || win.location.origin !== site || !offersIdentityPages(win)) return undefined;
  return {
    open: `${appScheme}://`,
    link: (link, here) => {
      const { pathname, hash } = new URL(link);
      return `${appScheme}://${pathname.replace(/^\/|\/$/g, '')}${here ? `?${HERE}=1` : ''}${hash}`;
    },
  };
}
