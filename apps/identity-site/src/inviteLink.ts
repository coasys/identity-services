import { hostUrl } from './hostUrl';

/** What an invite link holds: the host's address, and the secret of the operator's invite (a host that takes anyone has none). */
export interface Invite {
  /** `hostUrl` of the address: the origin the executor is dialed at. */
  host: string;
  secret?: string;
}

const MAX_TEXT = 512;

/**
 * The invite in a link's fragment: `#host=<host origin>&secret=<secret>`. Both are in the fragment, which never
 * reaches a server or its log, so nobody learns who is invited to which host. `undefined` for a fragment that
 * names no usable host (no address, or one that `hostUrl` refuses). Nothing else of the fragment is read.
 */
export function readInvite(fragment: string): Invite | undefined {
  const params = new URLSearchParams(fragment.replace(/^#/, ''));
  const host = params.get('host');
  const secret = params.get('secret') ?? '';
  if (!host || host.length > MAX_TEXT || secret.length > MAX_TEXT) return undefined;
  try {
    return { host: hostUrl(host), ...(secret ? { secret } : {}) };
  } catch {
    return undefined;
  }
}

/** The link of an invite on this site: what the QR code of a browser that cannot join carries, for the phone. */
export function inviteLink(page: string, { host, secret }: Invite): string {
  const params = new URLSearchParams({ host });
  if (secret) params.set('secret', secret);
  return `${page}#${params}`;
}

/** The page of an invite, on every host of this site and in the phone app. */
export const INVITE_ROUTE = '/invite';

/**
 * The invite in a text that somebody else wrote (a QR code, a paste): only a link of this very site (`site`, its
 * origin) to its `/invite`. The caller makes an address of its own from the answer and never opens the text.
 */
export function ownInvite(text: string, site: string): Invite | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  const page = url.pathname.replace(/\/$/, '');
  return url.origin === site && page === INVITE_ROUTE ? readInvite(url.hash) : undefined;
}
