import { checkBotClaim, openBotOffer, signBotAdd, signStoreRequest } from '@coasys/identity-wasm';

import { LinkFailure } from './approveLink';
import { type MasterVault, withMaster } from './masterVault';
import { appendBody, appendPath, offerPath, offersPath, type StoreClient, type StoreOffer, StoreRefused, UnknownId } from './store';
import { ready } from './wasm';

/** One long poll of the store, which refuses a `wait` over 8 s. */
const LIST_WAIT_SECONDS = 8;
/** How long after a lost call the page asks again. */
const RETRY_MS = 2000;
const encoder = new TextEncoder();

export interface BotLinkDeps {
  vault: MasterVault;
  store: StoreClient;
  /** Unix ms. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** What answered the link: its key, and what it calls itself, which nothing proves. */
export interface BotClaim {
  /** The bot shows the same one, if it is the person's bot that answered. */
  matchCode: string;
  deviceKey: string;
  hint?: string;
}

/** One bot on its way, in memory only: after a reload nobody can add it, and the person makes a new link. */
export interface BotLink {
  /** For the bot. It holds the one-time secret: show it, and keep it out of every address, log and storage. */
  link: string;
  /** Unix ms: from then on the store takes no answer. */
  expires: number;
  /**
   * Waits until something has answered the link, and checks the answer. It goes on through a lost connection, which
   * it tells `onReach`, and throws a `LinkFailure` (`Expired`, `Gone`, `Cancelled`) or the core's `{code, reason}`.
   */
  claimed(signal: AbortSignal, onReach?: (reached: boolean) => void): Promise<BotClaim>;
  /**
   * Adds what answered as a bot, and answers the log with it. A `LinkFailure` (`TooLate`) or a `{code, reason}` ends
   * the link. Any other `Error` is a call that failed: the same call again goes on, and adds nothing twice.
   */
  add(): Promise<unknown[]>;
  /** Ends the link at the store. Answers the log when an `add` whose answer was lost had arrived after all. */
  cancel(): Promise<unknown[] | undefined>;
}

/** The fields of an event that say which offer added a key. */
interface AddEvent {
  op: string;
  offer?: string;
}

/**
 * "Add a bot", the page with the master key: the steps of the desktop app (ad4m's `LinkFlow` with a `bot` offer), over
 * `@coasys/identity-wasm`. The kind is in the offer that the master key signed. The page spends the offer it made and
 * not the one the store lists, and `signBotAdd` takes the key's mark from it, so no answer to the link becomes a
 * device. The master key is never sent, also when the answer asks for it.
 */
export async function openBotLink(deps: BotLinkDeps): Promise<BotLink> {
  await ready();
  const { vault, store } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const seconds = () => Math.floor(now() / 1000);
  const sealed = await vault.load();
  if (!sealed) throw new Error('There is no ID in this browser.');
  const { scid } = sealed;

  const events = async (): Promise<unknown[]> => {
    const found = await store.events(scid);
    if (!found) throw new UnknownId();
    return found;
  };
  const header = (log: unknown[], method: string, path: string, body = '') =>
    withMaster(vault, (master) =>
      signStoreRequest(master, log, store.storeKey, method, path, encoder.encode(body), seconds()),
    );

  const first = await events();
  const { signedOffer, offerString, offerLink } = await withMaster(
    vault,
    (master) =>
      openBotOffer(master, first, store.base, seconds()) as {
        signedOffer: StoreOffer['offer'] & { offer: { expires: number } };
        offerString: string;
        offerLink: string;
      },
  );
  const { offerId, expires } = signedOffer.offer;
  await store.openOffer(scid, signedOffer);

  let view: unknown;
  /** The log, when it holds the `add` of this offer. */
  const landed = (log: unknown[]): unknown[] | undefined =>
    (log as AddEvent[]).some((event) => event.op === 'add' && event.offer === offerId) ? log : undefined;

  /** The answer to the link as the store lists it, or `undefined` while there is none. */
  const look = async (wait: number, lost: () => void): Promise<unknown> => {
    const reach = async <T>(call: Promise<T>): Promise<T> =>
      call.catch((failure: unknown) => {
        lost();
        throw failure;
      });
    const log = await reach(events());
    const listed = await reach(store.offers(scid, await header(log, 'GET', offersPath(scid)), wait));
    const mine = listed.find((entry) => entry.offer.offer.offerId === offerId);
    if (!mine) throw new LinkFailure(seconds() >= expires ? 'Expired' : 'Gone');
    return mine.state.state === 'claimed' ? mine.state.claim : undefined;
  };

  return {
    link: offerLink,
    expires: expires * 1000,
    async claimed(signal, onReach) {
      // The store's `wait` answers at the next change only, so the first look, and one after a lost call, do not wait.
      for (let wait = 0; ;) {
        if (signal.aborted) throw new LinkFailure('Cancelled');
        // Read before the look: an answer that came in time counts, also when the phone slept until after the end.
        const over = seconds() >= expires;
        let lost = false;
        let found: unknown;
        try {
          found = await look(wait, () => (lost = true));
        } catch (failure) {
          if (signal.aborted) throw new LinkFailure('Cancelled');
          if (!lost) throw failure;
        }
        if (signal.aborted) throw new LinkFailure('Cancelled');
        onReach?.(!lost);
        if (found) {
          // The match code covers the offer string's secret, which the store never sees.
          const claim = checkBotClaim(signedOffer, offerString, found) as BotClaim;
          view = found;
          return claim;
        }
        if (over) throw new LinkFailure('Expired');
        if (lost) await sleep(RETRY_MS);
        wait = lost ? 0 : Math.max(0, Math.min(LIST_WAIT_SECONDS, expires - seconds()));
      }
    },
    async add() {
      const log = await events();
      const there = landed(log);
      if (there) return there;
      // Signed for the log as it is now: another tab may have added to it.
      const add = await withMaster(vault, (master): unknown => signBotAdd(master, log, signedOffer, view));
      try {
        await store.appendEvents(scid, [add], undefined, await header(log, 'POST', appendPath(scid), appendBody([add])));
      } catch (failure) {
        // The store's word for an offer that no longer stands.
        if (failure instanceof StoreRefused && failure.error === 'claim') throw new LinkFailure('TooLate');
        throw failure;
      }
      return [...log, add];
    },
    async cancel() {
      await store.cancelOffer(scid, offerId, await header(await events(), 'DELETE', offerPath(scid, offerId)));
      return landed(await events());
    },
  };
}
