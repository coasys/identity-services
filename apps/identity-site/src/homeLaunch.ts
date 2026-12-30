import type { Holds } from './holder';

/** What the shell of the phone app sets (`apps/identity-app/src/openLinks.ts`). A browser has none of it. */
interface Shell {
  /** Settled when the link that started the app, if any, is dealt with. */
  __coasysLaunchReady?: Promise<void>;
  /** A link has taken this document: it is on its way to another page. */
  __coasysOpeningLink?: boolean;
}
const shell = globalThis as Shell;

export const openingLink = (): boolean => shell.__coasysOpeningLink === true;

/**
 * Whose the start page is: a person's own (it goes on to `/me`), a visitor's, or a `link`'s, which has the page already.
 * A link can come at any time, so it is asked for again after each wait: nothing may stand between the last look and
 * what the page does with the answer.
 */
export async function whoseStart(holds: () => Promise<Holds>): Promise<'link' | 'own' | 'visitor'> {
  await shell.__coasysLaunchReady;
  if (openingLink()) return 'link';
  const found = await holds();
  if (openingLink()) return 'link';
  return found === 'nothing' ? 'visitor' : 'own';
}
