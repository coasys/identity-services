import { phoneApp } from './appLink';
import { indexedDbBrowserKeyVault } from './browserKey';
import { Captcha } from './captcha';
import { eraseIdentity, onRemoved, tellRemoved } from './erase';
import { holds } from './holder';
import { browserName } from './link';
import type { Stage } from './look/parts';
import { indexedDbMasterVault } from './masterVault';
import { indexedDbRecordVault, PhoneRecord } from './record';
import type { ServerName } from './restoreProblem';
import type { WordsDeps } from './rotation';
import { type GoOn, runCreate } from './screens/create';
import { runLinkPage } from './screens/link';
import { type RestoreFor, runRestore } from './screens/restore';
import { StoreClient } from './store';
import { VouchClient } from './vouch';

declare const __ENDPOINTS__: {
  site: string;
  appScheme?: string;
  store: string;
  storeKey: string;
  identityServices: string;
  captchaPage: string;
  server: ServerName;
};

/** The Coasys ID app on this phone, where this page is in the phone's browser. */
export const app = phoneApp(__ENDPOINTS__);

/** What the entries share: the flows over this browser's own storage and this build's servers. */
export const store = new StoreClient(__ENDPOINTS__.store, __ENDPOINTS__.storeKey);

/** The record of the page that holds the master key. */
export const record = new PhoneRecord({
  vault: indexedDbMasterVault,
  state: indexedDbRecordVault,
  store,
  name: browserName(navigator.userAgent),
});

export const words: WordsDeps = { vault: indexedDbMasterVault, state: indexedDbRecordVault, store, record };

/** What this browser keeps of an identity. */
export const kept = {
  vault: indexedDbMasterVault,
  linked: indexedDbBrowserKeyVault,
  state: indexedDbRecordVault,
  storage: window.localStorage,
};

/**
 * Starts this page again when another tab removes the identity. Only where the page found one: a tab that is making a
 * new identity, with its words on the screen, is left alone.
 */
export async function followRemoval(react: () => void = () => window.location.reload()): Promise<void> {
  if ((await holds({ master: kept.vault, linked: kept.linked })) !== 'nothing') onRemoved(react);
}

export const createOn = (stage: Stage, goOn?: GoOn, onRestore?: () => void): Promise<void> =>
  runCreate({
    stage,
    vault: indexedDbMasterVault,
    linked: indexedDbBrowserKeyVault,
    store,
    record,
    vouch: new VouchClient(`${__ENDPOINTS__.identityServices}/api/vouch`),
    captcha: (did) => new Captcha(__ENDPOINTS__.captchaPage, did),
    goOn,
    onRestore,
  });

export const restoreOn = (stage: Stage, goOn?: GoOn, wants?: RestoreFor): Promise<void> =>
  runRestore({ ...words, stage, goOn, wants, server: __ENDPOINTS__.server });

export const linkOn = (stage: Stage, onLinked?: () => void, onBack?: () => void): Promise<void> =>
  runLinkPage({
    stage,
    masterVault: indexedDbMasterVault,
    vault: indexedDbBrowserKeyVault,
    store,
    hint: browserName(navigator.userAgent),
    origin: window.location.origin,
    onLinked,
    app,
    onBack,
    unlink: async ({ scid }) => {
      await eraseIdentity(kept, scid);
      tellRemoved();
    },
  });
