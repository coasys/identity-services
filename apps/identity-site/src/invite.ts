import './look/tokens.css';
import './look/base.css';
import './look/flow.css';

import { indexedDbBrowserKeyVault } from './browserKey';
import { offersIdentityPages } from './device';
import { pageAddress } from './gate';
import { holds } from './holder';
import { addHostedDevice, HostJoinError } from './hostJoin';
import { PhoneHosts, within } from './hosts';
import { inviteLink, readInvite } from './inviteLink';
import { Stage } from './look/parts';
import { indexedDbMasterVault } from './masterVault';
import { record, store } from './page';
import { type AppEntry, nameOf } from './registry';
import { runInvite } from './screens/invite';
import { ad4mExecutor } from './session';

/**
 * `/invite#host=<host origin>&secret=<secret>`: a host operator's invite link. The page that holds the master key adds
 * the host as one of the person's devices, after the step for a new host; any other browser shows the QR code for
 * the phone. The fragment is read, then dropped from the address bar before anything else: it holds the secret.
 */
declare const __ENDPOINTS__: { apps: Record<string, AppEntry> };

const invite = readInvite(window.location.hash);
const link = invite ? inviteLink(pageAddress(window.location), invite) : '';
window.history.replaceState(null, '', window.location.pathname);

const phoneHosts = new PhoneHosts(record, store, async () => (await indexedDbMasterVault.load())?.scid);
const [back] = Object.entries(__ENDPOINTS__.apps).find(([, entry]) => nameOf(entry) === 'Coasys') ?? [];

await runInvite({
  stage: Stage.ofPage(),
  invite,
  link,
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
