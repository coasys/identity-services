/**
 * Which link the app followed last, for this session of the WebView: both systems give the link that started the app
 * again to every page. Only a SHA-256 of it is kept. The link itself may hold the secret of an operator's invite in its
 * fragment, and a storage is no place for that.
 */
const SEEN = 'coasys-app-launch';
/** The app has started and does not know yet whether a link started it. `homeLaunch.ts` of the site waits for that. */
const PENDING = 'pending';

async function markOf(url: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function starting(storage: Storage = sessionStorage): void {
  if (!storage.getItem(SEEN)) storage.setItem(SEEN, PENDING);
}

export function settle(storage: Storage = sessionStorage): void {
  if (storage.getItem(SEEN) === PENDING) storage.removeItem(SEEN);
}

export const isNewLink = async (url: string, storage: Storage = sessionStorage): Promise<boolean> =>
  storage.getItem(SEEN) !== (await markOf(url));

export async function markLink(url: string, storage: Storage = sessionStorage): Promise<void> {
  storage.setItem(SEEN, await markOf(url));
}
