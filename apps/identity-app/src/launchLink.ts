/**
 * Which links the app has followed, for this session of the WebView: both systems give a link that started the app again
 * to every page, and Android goes on naming the first one after others have come. Only a SHA-256 of each is kept. A link
 * may hold the secret of an operator's invite in its fragment, and a storage is no place for that.
 */
const FOLLOWED = 'coasys-app-launch';

export async function markOf(url: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const marks = (storage: Storage): string[] => (storage.getItem(FOLLOWED) ?? '').split(' ').filter(Boolean);

export const isFollowed = (mark: string, storage: Storage): boolean => marks(storage).includes(mark);

export function keepMark(mark: string, storage: Storage): void {
  if (!isFollowed(mark, storage)) storage.setItem(FOLLOWED, [...marks(storage), mark].join(' '));
}
