import { offersIdentityPages } from './device';
import { INVITE_ROUTE, inviteLink, readInvite } from './inviteLink';

/**
 * The way from a page in a phone's browser to the Coasys ID app on the same phone. iOS keeps a link to a page's own
 * domain in the browser, so the app has an address scheme of its own: `<app id>://d#…` and `<app id>://invite#…`, the
 * same links as in the QR codes.
 *
 * Nobody owns a scheme: another app can register it and get the link, and any page can open the app with a link of its
 * own. So a link is made only from what is known to be public (`publicPart`): the code of a browser (public keys and a
 * nonce) or a host's address, never the secret of an operator's invite. And both ends
 * check as they do for a QR code: the app asks the person first, the browser names the identity and shows the code that
 * the person types.
 */
export interface PhoneApp {
  /** Brings the app to the front as the person left it. */
  open: string;
  /**
   * Opens a link of this site (`/d#…`, `/invite#…`) in the app. `here`: this very browser asks, and waits for the answer.
   * `undefined` for a link that holds anything but what is known to be public: the page then says another way.
   */
  link(link: string, here: boolean): string | undefined;
}

/** A browser's code, whole: the prefix and base58. An app's code or a bot's offer has no business in a link to the app. */
const BROWSER_CODE = /^#coasys:device:1:[1-9A-HJ-NP-Za-km-z]+$/;

/**
 * The page and the fragment that may go through a scheme, made again from the fields that are known to be public. This is
 * a list of what may pass, not of what may not: a new field of a link stays out until somebody adds it here.
 */
function publicPart(link: string): string | undefined {
  const { pathname, hash } = new URL(link);
  const page = pathname.replace(/\/$/, '');
  if (page === '/d') return BROWSER_CODE.test(hash) ? hash : undefined;
  if (page !== INVITE_ROUTE || [...new URLSearchParams(hash.slice(1)).keys()].join() !== 'host') return undefined;
  const invite = readInvite(hash);
  return invite && inviteLink('', { host: invite.host });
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
      const fragment = publicPart(link);
      if (!fragment) return undefined;
      return `${appScheme}://${new URL(link).pathname.replace(/^\/|\/$/g, '')}${here ? `?${HERE}=1` : ''}${fragment}`;
    },
  };
}
