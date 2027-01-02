import './look/tokens.css';
import './look/base.css';
import './look/flow.css';

import { isHere } from './appLink';
import { offersIdentityPages } from './device';
import { linkTo, Stage } from './look/parts';
import { indexedDbMasterVault } from './masterVault';
import { app as appHere, createOn, followRemoval, record, restoreOn, store, words } from './page';
import { runApprovePage } from './screens/approve';
import { arrive } from './screens/arrive';
import { OPEN_APP } from './screens/openApp';
import { resumeChange } from './screens/resume';

declare const __ENDPOINTS__: { site: string };

const stage = Stage.ofPage();
const phoneApp = appHere;
// The phone's own camera opens the QR code here, with the device string in the fragment. It is taken out of
// the address first, so a reload or the history does not start the same link again.
// The link is written with the site's own address: the phone app serves this page at an origin of its own.
const opened = window.location.hash.length > 1 ? `${__ENDPOINTS__.site}/d${window.location.hash}` : undefined;
const here = isHere(window.location.search);
if (opened) history.replaceState(null, '', window.location.pathname);
// A second scan can open in this same tab, which only changes the fragment.
window.addEventListener('hashchange', () => {
  if (window.location.hash.length > 1) window.location.reload();
});
const vault = indexedDbMasterVault;
await resumeChange(stage, words);
if (!(await vault.load()) && offersIdentityPages()) {
  await arrive({
    stage,
    title: 'First you need an ID',
    text: 'This browser has no ID yet. Set one up, then add the device.',
    create: (goOn, onRestore) => void createOn(stage, goOn, onRestore),
    restore: (goOn) => void restoreOn(stage, goOn),
    back: 'Continue',
    app: phoneApp && (() => linkTo(OPEN_APP, (opened && phoneApp.link(opened, false)) || phoneApp.open)),
  });
}
await followRemoval();
void runApprovePage({ stage, vault, store, record, opened, site: __ENDPOINTS__.site, here });
