import './look/tokens.css';
import './look/base.css';
import './look/flow.css';

import { isHere } from './appLink';
import { indexedDbBrowserKeyVault } from './browserKey';
import { offersIdentityPages } from './device';
import { pageAddress } from './gate';
import { holds } from './holder';
import { hostUrl } from './hostUrl';
import { addHostedDevice, HostJoinError } from './hostJoin';
import { PhoneHosts, within } from './hosts';
import { inviteLink, readInvite } from './inviteLink';
import { Stage } from './look/parts';
import { indexedDbMasterVault } from './masterVault';
import { app, followRemoval, record, store, words } from './page';
import { type AppEntry, nameOf } from './registry';
import { runInvite } from './screens/invite';
import { resumeChange } from './screens/resume';
import { ad4mExecutor } from './session';
import { usedHosts } from './usedHosts';

/**
 * `/invite#host=<host origin>&secret=<secret>`: a host operator's invite link. The page that holds the master key adds
 * the host as one of the person's devices, after the step for a new host; any other browser shows the QR code for
 * the phone. The fragment is read, then dropped from the address bar before anything else: it holds the secret.
 */
declare const __ENDPOINTS__: { apps: Record<string, AppEntry> };

const invite = readInvite(window.location.hash);
const link = invite ? inviteLink(pageAddress(window.location), invite) : '';
const here = isHere(window.location.search);
window.history.replaceState(null, '', window.location.pathname);

// Another link can open in this same tab, or in the phone app, which only changes the fragment.
window.addEventListener('hashchange', () => {
  if (window.location.hash.length > 1) window.location.reload();
});

const stage = Stage.ofPage();
const phoneHosts = new PhoneHosts(record, store, async () => (await indexedDbMasterVault.load())?.scid);
const [back] = Object.entries(__ENDPOINTS__.apps).find(([, entry]) => nameOf(entry) === 'Coasys') ?? [];

await runInvite({
  stage,
  invite,
  resume: () => resumeChange(stage, words),
  follow: (react) => followRemoval(react),
  listed: async (host) => {
    if (!(await indexedDbMasterVault.load())) return false;
    const { options } = await phoneHosts.list(usedHosts(window.localStorage));
    return options.some((option) => {
      try {
        return hostUrl(option.url) === host;
      } catch {
        return false;
      }
    });
  },
  link,
  // None for an invite with a secret: another app can take the scheme.
  app: invite && app?.link(link, false),
  hasApp: !!app,
  here,
  holds: () => holds({ master: indexedDbMasterVault, linked: indexedDbBrowserKeyVault }),
  makesIds: offersIdentityPages(),
  hostInfo: async (host) => {
    const executor = ad4mExecutor(host);
    try {
      return await within(8000, executor.hostInfo());
    } finally {
      executor.close();
    }
  },
  join: async (host, secret) => {
    const sealed = await indexedDbMasterVault.load();
    if (!sealed) throw new HostJoinError('There is no ID in this browser.');
    // A write of the list in progress may add a key to the log: let it finish first.
    await phoneHosts.idle();
    const executor = ad4mExecutor(host);
    try {
      await addHostedDevice({
        vault: indexedDbMasterVault,
        store,
        host: executor,
        scid: sealed.scid,
        inviteSecret: secret,
        onAdded: (added) => phoneHosts.added(host, added),
      });
    } finally {
      executor.close();
    }
  },
  back,
});
