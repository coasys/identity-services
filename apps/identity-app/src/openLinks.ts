import { isFollowed, keepMark, markOf as sha256 } from './launchLink';

export interface OpenLinksDeps {
  /** The link that started the app, as the system names it on every page (`App.getLaunchUrl`). */
  launchLink: () => Promise<string | undefined>;
  /** A link that comes while the app runs, or at its start (`appUrlOpen`). */
  onLink: (listener: (url: string) => void) => void;
  /** Whether the app has a page for this link. */
  takes: (url: string) => boolean;
  /** Goes to the page of the link; `false` when this document is there already. */
  follow: (url: string) => boolean;
  storage: Storage;
  markOf?: (url: string) => Promise<string>;
}

/**
 * Follows the links that open the app. A link comes in one of two ways, or in both, in any order. The answer is there when
 * the launch link is dealt with; the start page waits for it.
 *
 * An event takes the page in the turn it comes: it says so to the start page (`openingLink` of `homeLaunch.ts`) and
 * navigates before it waits for anything. A wait there would let the start page go to `/me`, and the link would be lost
 * with this document. The mark is written beside it: if this document ends first, the worst is that the next page follows
 * the same link once more.
 */
export async function openLinks({
  launchLink,
  onLink,
  takes,
  follow,
  storage,
  markOf = sha256,
}: OpenLinksDeps): Promise<void> {
  let taken = false;
  const open = (url: string): void => {
    taken = true;
    (globalThis as { __coasysOpeningLink?: boolean }).__coasysOpeningLink = true;
    follow(url);
  };
  onLink((url) => {
    if (!takes(url)) return;
    open(url);
    void markOf(url).then(
      (mark) => keepMark(mark, storage),
      () => undefined,
    );
  });
  try {
    const url = await launchLink();
    if (!url || !takes(url)) return;
    const mark = await markOf(url);
    const known = isFollowed(mark, storage);
    keepMark(mark, storage);
    // A link that came as an event meanwhile is this one or a newer one.
    if (!known && !taken) open(url);
  } catch {
    // No launch link to be had: the start page goes on.
  }
}
