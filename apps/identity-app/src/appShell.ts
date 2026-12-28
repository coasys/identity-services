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

void App.getLaunchUrl().then((launch) => {
  const url = launch?.url;
  if (!url || sessionStorage.getItem(SEEN) === url) return;
  sessionStorage.setItem(SEEN, url);
  follow(url);
});

void App.addListener('appUrlOpen', (event) => follow(event.url));
