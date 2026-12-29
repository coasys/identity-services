import { liveKeys } from './browsers';
import type { StoreClient } from './store';
import { inFront } from './visibility';

/** The wait of a linked browser for a host that the phone adds. */
export interface KeyWatch {
  /** Answers when the key log has a key of a device it did not have before. After an abort it never answers. */
  next(signal: AbortSignal): Promise<void>;
}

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
  const look = async (): Promise<boolean> => {
    const own = await scid();
    if (!own) return false;
    const keys = (await liveKeys(store, own)).filter((key) => !key.browser && !key.bot).map((key) => key.sign);
    const fresh = !!known && keys.some((key) => !known!.has(key));
    known = new Set(keys);
    return fresh;
  };
  return {
    async next(signal) {
      for (let looks = 0; !signal.aborted; looks++) {
        // A lost call is made again at the next look.
        if (await look().catch(() => false)) {
          await shown();
          return;
        }
        await sleep(looks < OFTEN ? EVERY_MS : SELDOM_MS);
      }
      await new Promise<never>(() => undefined);
    },
  };
}
