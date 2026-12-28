import './look/tokens.css';
import './look/base.css';
import './site/site.css';
import './site/home.css';

import { indexedDbBrowserKeyVault } from './browserKey';
import { holds } from './holder';
import { button, node, paragraph } from './look/parts';
import { indexedDbMasterVault, keepStash } from './masterVault';
import { pendingStash, STASH_QUESTION } from './nativeWrap';
import { startLanding } from './site/landing';

// A page the browser kept from before (the Back button) may be the visitor's page from before `/create`.
addEventListener('pageshow', (event) => event.persisted && location.reload());

// The page stays blank until the browser has said whose it is (`home.css`), so nobody sees the wrong one.
// In the phone app the shell may be opening a link. Wait, and do not send that start to /me.
const launchReady = (globalThis as { __coasysLaunchReady?: Promise<void> }).__coasysLaunchReady;
if (launchReady) await launchReady;
const launch = sessionStorage.getItem('coasys-app-launch');
// An https value means the shell is opening that link. This start page must not go to /me.
if (!launch?.startsWith('https:')) {
  const visits = (await holds({ master: indexedDbMasterVault, linked: indexedDbBrowserKeyVault })) === 'nothing';
  const stash = visits ? await pendingStash() : undefined;
  document.documentElement.dataset.who = visits ? 'visitor' : 'own';
  if (!visits) location.replace('/me');
  else {
    if (stash) {
      const ask = node('section');
      ask.append(
        node('h1', STASH_QUESTION),
        paragraph('Say yes only if this is your ID.'),
        button(
          'Use it',
          async () => {
            await keepStash(indexedDbMasterVault, stash);
            location.replace('/me');
          },
          'main',
        ),
        button('Not now', () => ask.remove()),
      );
      document.getElementById('main')?.prepend(ask);
    }
    startLanding();
  }
}
