import { App } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';

import { nativeBridgePage, readBridgeFacts } from '../../identity-site/src/bridgeGuard';
import config from '../capacitor.config';
import { routeDeepLink } from './deepLink';
import { openLinks } from './openLinks';
import { showTestBuild, testBuildNotice } from './testBuild';
import { hasAppPass, isPhoneRoute, oldWebViewPage, showOldWebView, withAppPass } from './webViewGate';

/** Makes `Capacitor.Plugins.NativeKeyWrap` before the site's scripts run. */
registerPlugin('NativeKeyWrap');

function paintTestBuild(): void {
  const line = testBuildNotice(Capacitor.getPlatform(), config.appId ?? '');
  if (!line || document.querySelector('[data-coasys-test-build]')) return;
  showTestBuild(line);
}

// Before any await. A missing Android bridge draws the same page as an old WebView and stops.
// iOS is native without `androidBridge`. That question is not asked there.
const bridgePage = nativeBridgePage(readBridgeFacts());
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

/** The start page waits for this before it sends a person to `/me`: see `openLinks.ts`. */
(globalThis as { __coasysLaunchReady?: Promise<void> }).__coasysLaunchReady = openLinks({
  launchLink: async () => (await App.getLaunchUrl())?.url,
  onLink: (listener) => void App.addListener('appUrlOpen', ({ url }) => listener(url)),
  takes: (url) => routeDeepLink(url) !== undefined,
  follow,
  storage: sessionStorage,
});
