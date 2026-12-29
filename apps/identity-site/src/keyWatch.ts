import { liveKeys } from './browsers';
import type { StoreClient } from './store';
import { inFront } from './visibility';

/** The wait of a linked browser for a host that the phone adds. */
export interface KeyWatch {
  /**
   * `added`: the key log has a key of a device it did not have before. `unsure`: the first list this watch got came
   * late, so the key may be in it already; at most once for a watch. After an abort it never answers, and the key it
   * saw is still new to the next wait.
   */
  next(signal: AbortSignal): Promise<'added' | 'unsure'>;
}

/** A first list that took longer may be younger than the code on the screen. */
const LATE_MS = 3000;
const EVERY_MS = 2000;
/** After this many looks (five minutes) the person is not on the way to their phone: look less often. */
const OFTEN = 150;
const SELDOM_MS = 10_000;

/**
 * Watches the public key log of a person for a new key that is no browser's and no bot's: what a host gets when the person
 * adds it. The log does not say whose key it is, so the caller asks its host. One watch goes through all the waits for one
 * host, so that a key which came between two of them counts.
 */
export function watchKeys({
  store,
  scid,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  shown = inFront,
}: {
  store: StoreClient;
  /** Whose log. `undefined` while this browser holds no key. */
  scid: () => Promise<string | undefined>;
  sleep?: (ms: number) => Promise<void>;
  /** Waits until the person is back at this window. */
  shown?: () => Promise<void>;
}): KeyWatch {
  let known: Set<string> | undefined;
  /** When the first read began, whatever became of it. */
  let began: number | undefined;
  /** What the log says now. Nothing is remembered here: only the wait that answers may use a new key up. */
  const look = async (): Promise<{ keys: Set<string>; news?: 'added' | 'unsure' }> => {
    const first = began === undefined;
    began ??= Date.now();
    const own = await scid();
    if (!own) throw new Error('There is no key in this browser.');
    const keys = new Set((await liveKeys(store, own)).filter((key) => !key.browser && !key.bot).map((key) => key.sign));
    if (!known) return { keys, news: first && Date.now() - began < LATE_MS ? undefined : 'unsure' };
    return { keys, news: [...keys].some((key) => !known!.has(key)) ? 'added' : undefined };
  };
  return {
    async next(signal) {
      for (let looks = 0; !signal.aborted; looks++) {
        // A lost call is made again at the next look.
        const seen = await look().catch(() => undefined);
        if (seen?.news) await shown();
        // An aborted wait has nobody to tell: it leaves the key to the wait after it.
        if (signal.aborted) break;
        if (seen) known = seen.keys;
        if (seen?.news) return seen.news;
        await sleep(looks < OFTEN ? EVERY_MS : SELDOM_MS);
      }
      return new Promise<never>(() => undefined);
    },
  };
}
