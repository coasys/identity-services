import './look/tokens.css';
import './look/base.css';
import './site/site.css';
import './site/home.css';

import { indexedDbBrowserKeyVault } from './browserKey';
import { nativeBridgePage, readBridgeFacts } from './bridgeGuard';
import { holds } from './holder';
import { shouldSkipHome } from './homeLaunch';
import { button, node, paragraph } from './look/parts';
import { indexedDbMasterVault, keepStash } from './masterVault';
import { pendingStash, STASH_QUESTION } from './nativeWrap';
import { startLanding } from './site/landing';

// A page the browser kept from before (the Back button) may be the visitor's page from before `/create`.
addEventListener('pageshow', (event) => event.persisted && location.reload());

// The page stays blank until the browser has said whose it is (`home.css`), so nobody sees the wrong one.
// Android with no origin-restricted bridge must not read or write a key. iOS has no `androidBridge`.
const bridgeBlocked = nativeBridgePage(readBridgeFacts());
// The start page hides its body until `data-who` is set. The shell already drew the message.
if (bridgeBlocked) document.documentElement.dataset.who = 'visitor';

// In the phone app the shell may be opening a link. Wait, and skip only that one document.
const launchReady = (globalThis as { __coasysLaunchReady?: Promise<void> }).__coasysLaunchReady;
if (!bridgeBlocked && launchReady) await launchReady;
const openingThisDocument = (globalThis as { __coasysOpeningLink?: boolean }).__coasysOpeningLink === true;
if (!bridgeBlocked && !shouldSkipHome(openingThisDocument)) {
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
