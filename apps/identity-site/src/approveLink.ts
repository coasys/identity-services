import { DeviceLink, deviceStringKind, KelChain, signStoreRequest } from '@coasys/identity-wasm';

import { type MasterKey, type MasterVault, withMaster } from './masterVault';
import { appendBody, appendPath, offerPath, offersPath, type StoreClient, type StoreOffer, UnknownId } from './store';
import { ready } from './wasm';

/** One long poll of the store, which refuses a `wait` over 8 s. */
const LIST_WAIT_SECONDS = 8;
/** A phone stops a page that is not in front, and its call to the store fails when the person comes back. */
const TRIES = 5;
const RETRY_MS = 1000;
const encoder = new TextEncoder();

export interface ApproveDeps {
  vault: MasterVault;
  store: StoreClient;
  /** Unix ms. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** What shows a code, by its own word: a browser, which signs in on web pages, or an app, which acts as the person. */
export type ShownBy = 'sign-in' | 'device';

/** The other device's claim: its key, and what it calls itself (nothing proves that name; an app gives none). */
export interface Claimant {
  deviceKey: string;
  hint?: string;
}

/** One link in progress on the page that holds the master key. In memory only: after a reload the person scans again. */
export interface OpenLink {
  /** The identity the other device is joining. */
  scid: string;
  /** Waits until the other device has claimed the offer, and checks the claim. */
  claimed(signal: AbortSignal): Promise<Claimant>;
  /**
   * Takes the typed code. The core judges one code per link: a wrong or late one ends the link, deletes the
   * offer and throws the core's `{code, reason}`. An `Error` is a call to the store that failed: the same
   * call again goes on from there, and judges no code twice.
   */
  approve(code: string): Promise<void>;
  /** Deletes the offer at the store. */
  cancel(): Promise<void>;
}

/** Whether a scanned text is a device link of any Coasys identity site, or the bare device string. */
export const isDeviceLink = (text: string): boolean => /^(https?:\/\/[^\s#?]+#)?coasys:device:1:\S+$/.test(text.trim());

/** What the scanned text is a code of. Nothing is sent: the person is asked with the words for it first. */
export async function shownBy(scanned: string): Promise<ShownBy> {
  await ready();
  return deviceStringKind(scanned.trim()) as ShownBy;
}

/** The wait for the other device is over; `reason` is a name of the core's, or `Gone` or `Cancelled`. */
export class LinkFailure extends Error {
  constructor(readonly reason: string) {
    super(`the link is over: ${reason}`);
    this.name = 'LinkFailure';
  }
}

/**
 * The phone's side of "link this browser" and "link this app", over `DeviceLink` of `@coasys/identity-wasm`: an
 * offer bound to the scanned key, its sealed ticket, the check of the claim, and the `add` for the one typed
 * code. The match code is never known here: the person reads it off the other screen. `kind` is what the person
 * was asked about: the core opens nothing for a code of the other kind. The master key is never sent: a browser
 * that asks for it is refused, and an app, which always says that it could keep it, gets no answer to that.
 */
export async function openDeviceLink(deps: ApproveDeps, scanned: string, kind: ShownBy): Promise<OpenLink> {
  await ready();
  const { vault, store } = deps;
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const seconds = () => Math.floor((deps.now ?? Date.now)() / 1000);
  const sealed = await vault.load();
  if (!sealed) throw new Error('There is no identity in this browser.');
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
  const link = await withMaster(vault, (master: MasterKey) =>
    DeviceLink.open(master, first, scanned.trim(), store.base, store.storeKey, seconds(), kind),
  );
  const cancel = async () =>
    store.cancelOffer(scid, link.offerId, await header(await events(), 'DELETE', offerPath(scid, link.offerId)));

  const { signedOffer, inboxPath, inboxBody, inboxHeader } = link.requests() as {
    signedOffer: unknown;
    inboxPath: string;
    inboxBody: string;
    inboxHeader: string;
  };
  await store.openOffer(scid, signedOffer);
  try {
    await store.putMessage(inboxPath, inboxBody, inboxHeader);
  } catch (failure) {
    await cancel().catch(() => undefined);
    throw failure;
  }

  let view: unknown;
  let claimant: Claimant | undefined;
  let add: unknown;

  const publish = async (): Promise<void> => {
    const log = await events();
    // An earlier try may have arrived although its answer was lost.
    const chain = KelChain.fold(log);
    const there = chain.deviceKeyId(claimant!.deviceKey);
    chain.free();
    if (there) return;
    await store.appendEvents(scid, [add], undefined, await header(log, 'POST', appendPath(scid), appendBody([add])));
  };

  return {
    scid,
    async claimed(signal) {
      for (let lost = 0; ;) {
        if (signal.aborted) throw new LinkFailure('Cancelled');
        if (seconds() >= link.expires) throw new LinkFailure('Expired');
        let listed: StoreOffer[];
        try {
          listed = await store.offers(
            scid,
            await header(await events(), 'GET', offersPath(scid)),
            Math.min(LIST_WAIT_SECONDS, link.expires - seconds()),
          );
          lost = 0;
        } catch (failure) {
          if (!(failure instanceof Error) || failure instanceof UnknownId || ++lost === TRIES) throw failure;
          await sleep(RETRY_MS);
          continue;
        }
        if (signal.aborted) throw new LinkFailure('Cancelled');
        const mine = listed.find((entry) => entry.offer.offer.offerId === link.offerId);
        if (!mine) throw new LinkFailure('Gone');
        if (mine.state.state !== 'claimed') continue;
        view = mine.state.claim;
        claimant = link.checkClaim(view, seconds()) as Claimant;
        return claimant;
      }
    },
    async approve(code) {
      if (!add) {
        const log = await events();
        try {
          add = await withMaster(vault, (master): unknown => link.approve(master, log, view, code, seconds()));
        } catch (failure) {
          await cancel().catch(() => undefined);
          throw failure;
        }
      }
      await publish();
    },
    cancel,
  };
}
