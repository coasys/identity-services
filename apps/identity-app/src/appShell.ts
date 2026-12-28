import { App } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';

import { routeDeepLink } from './deepLink';

/** Makes `Capacitor.Plugins.NativeKeyWrap` before the site's scripts run. */
registerPlugin('NativeKeyWrap');

const SEEN = 'coasys-app-launch';

function follow(url: string | undefined): void {
  if (!url) return;
  const path = routeDeepLink(url);
  if (!path) return;
  const here = `${location.pathname.replace(/\/+$/, '') || '/'}${location.hash}`;
  const there = path.startsWith('/d#') ? path : path.replace(/\/+$/, '') || '/';
  if (here === there || here === `${there}/`) return;
  location.replace(path);
}

/**
 * The start page sends an existing identity to /me. That runs in the same turn as this
 * lookup. `pending` is set before the site's module awaits, and `__coasysLaunchReady`
 * resolves after the link has been applied, so /me does not replace /d.
 */
const launchReady = new Promise<void>((resolve) => {
  if (!sessionStorage.getItem(SEEN)) sessionStorage.setItem(SEEN, 'pending');
  const finish = (): void => {
    if (sessionStorage.getItem(SEEN) === 'pending') sessionStorage.removeItem(SEEN);
    resolve();
  };
  void App.getLaunchUrl().then((launch) => {
    const url = launch?.url;
    if (url && sessionStorage.getItem(SEEN) !== url && routeDeepLink(url)) {
      sessionStorage.setItem(SEEN, url);
      follow(url);
    }
    finish();
  }, finish);
});
(globalThis as { __coasysLaunchReady?: Promise<void> }).__coasysLaunchReady = launchReady;

void App.addListener('appUrlOpen', (event) => follow(event.url));
