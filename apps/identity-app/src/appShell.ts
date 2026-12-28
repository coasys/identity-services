import { App } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';

import { bridgeGuardMessage, userAgentMajor } from '../../identity-site/src/bridgeGuard';
import config from '../capacitor.config';
import { routeDeepLink } from './deepLink';
import { showTestBuild, testBuildNotice } from './testBuild';
import { hasAppPass, isPhoneRoute, oldWebViewPage, showOldWebView, withAppPass } from './webViewGate';

/** Makes `Capacitor.Plugins.NativeKeyWrap` before the site's scripts run. */
registerPlugin('NativeKeyWrap');

/** True in the app even after the open JavaScript interface has been removed. */
function inThisApp(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  return typeof (globalThis as { WEBVIEW_SERVER_URL?: unknown }).WEBVIEW_SERVER_URL === 'string';
}

function paintTestBuild(): void {
  const line = testBuildNotice(Capacitor.getPlatform(), config.appId ?? '');
  if (!line || document.querySelector('[data-coasys-test-build]')) return;
  showTestBuild(line);
}

// Before any await. A missing bridge draws the same page as an old WebView and stops.
const bridgePage = bridgeGuardMessage(
  userAgentMajor(navigator.userAgent),
  typeof (globalThis as { androidBridge?: unknown }).androidBridge !== 'undefined',
  inThisApp(),
);
if (bridgePage) {
  showOldWebView(bridgePage, () => location.reload());
  paintTestBuild();
  await new Promise<void>(() => {});
}

paintTestBuild();

/** True when this WebView can make an Ed25519 key. The key from the probe is discarded. */
async function ed25519Works(): Promise<boolean> {
  try {
    await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Phone routes first load `webview-gate/index.html` (`data-coasys-gate`), which has no site script.
 * An old WebView stays on that document: one page, no key, nothing sent. A working WebView is sent
 * to the same path with `?coasys_app=1`, and only then does the local server attach the site script.
 * A phone browser has no app shell, so this never runs there.
 */
if (Capacitor.isNativePlatform() && isPhoneRoute(location.pathname) && document.body?.dataset.coasysGate === '1') {
  const page = oldWebViewPage(navigator.userAgent, await ed25519Works());
  if (page) {
    showOldWebView(page, () => location.reload());
    paintTestBuild();
    await new Promise<void>(() => {});
  }
  location.replace(withAppPass(`${location.pathname}${location.search}${location.hash}`));
  await new Promise<void>(() => {});
}

const SEEN = 'coasys-app-launch';

function follow(url: string | undefined): boolean {
  if (!url) return false;
  const path = routeDeepLink(url);
  if (!path) return false;
  // A page that already passed the check keeps the query, so the site script stays attached.
  const dest = hasAppPass(location.search) ? withAppPass(path) : path;
  const target = new URL(dest, location.origin);
  const herePath = location.pathname.replace(/\/+$/, '') || '/';
  const destPath = target.pathname.replace(/\/+$/, '') || '/';
  if (herePath === destPath && location.hash === target.hash && hasAppPass(location.search) === hasAppPass(target.search)) {
    return false;
  }
  location.replace(dest);
  return true;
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
      if (follow(url)) (globalThis as { __coasysOpeningLink?: boolean }).__coasysOpeningLink = true;
    }
    finish();
  }, finish);
});
(globalThis as { __coasysLaunchReady?: Promise<void> }).__coasysLaunchReady = launchReady;

void App.addListener('appUrlOpen', (event) => follow(event.url));
