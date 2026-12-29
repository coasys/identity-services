import './look/tokens.css';
import './look/base.css';
import './site/site.css';
import './site/home.css';

import { indexedDbBrowserKeyVault } from './browserKey';
import { nativeBridgePage, readBridgeFacts } from './bridgeGuard';
import { holds } from './holder';
import { whoseStart } from './homeLaunch';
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

// In the phone app a link may be on its way to another page: then this one does nothing.
const whose = bridgeBlocked
  ? undefined
  : await whoseStart(() => holds({ master: indexedDbMasterVault, linked: indexedDbBrowserKeyVault }));
if (whose === 'own') {
  document.documentElement.dataset.who = 'own';
  location.replace('/me');
} else if (whose === 'visitor') {
  const stash = await pendingStash();
  document.documentElement.dataset.who = 'visitor';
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
