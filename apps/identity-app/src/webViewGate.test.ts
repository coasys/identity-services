import { describe, expect, it } from 'vitest';

import {
  chromeVersion,
  hasAppPass,
  isPhoneRoute,
  MIN_WEBVIEW,
  oldWebViewPage,
  WEBVIEW_TITLE,
  withAppPass,
} from './webViewGate';
import java from '../android/app/src/main/java/org/coasys/id/dev/DirectoryIndexClient.java?raw';

const UA_124 =
  'Mozilla/5.0 (Linux; Android 15; sdk_gphone64_x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.219 Mobile Safari/537.36';
const UA_137 =
  'Mozilla/5.0 (Linux; Android 16; sdk_gphone64_x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.7204.0 Mobile Safari/537.36';

describe('oldWebViewPage', () => {
  it('reads the Chrome version token', () => {
    expect(chromeVersion(UA_124)).toBe('124.0.6367.219');
    expect(chromeVersion(UA_137)).toBe('137.0.7204.0');
    expect(chromeVersion('no token')).toBeNull();
    expect(MIN_WEBVIEW).toBe(137);
  });

  it('returns null when Ed25519 works, whatever the user agent says', () => {
    expect(oldWebViewPage(UA_124, true)).toBeNull();
    expect(oldWebViewPage('not a browser', true)).toBeNull();
  });

  it('names the update and the version when Ed25519 is missing', () => {
    const page = oldWebViewPage(UA_124, false);
    expect(page?.title).toBe(WEBVIEW_TITLE);
    expect(page?.version).toBe('124.0.6367.219');
    expect(page?.lines).toEqual([
      "This phone's WebView is too old for Coasys ID.",
      'Coasys ID needs Android System WebView 137 or newer.',
      "Open Google Play, search for 'Android System WebView' and update it, then open Coasys ID again.",
      'This WebView reports Chrome/124.0.6367.219.',
    ]);
  });

  it('says when the user agent has no Chrome version', () => {
    const page = oldWebViewPage('Android WebView', false);
    expect(page?.version).toBeNull();
    expect(page?.lines.at(-1)).toBe('This WebView did not report a Chrome version.');
  });

  it('treats the phone routes as the ones that must stop', () => {
    for (const path of ['/create', '/create/', '/restore', '/d', '/d/', '/connect', '/me', '/me/index.html', '/invite', '/invite/']) {
      expect(isPhoneRoute(path), path).toBe(true);
    }
    for (const path of ['/', '/app', '/app/', '/link', '/how-it-works', '/native-selftest.html', '/webview-gate']) {
      expect(isPhoneRoute(path), path).toBe(false);
    }
  });

  it('names the same routes as the Android server, which holds the script back', () => {
    const named = [...java.matchAll(/"(\/[a-z]+)"\.equals\(bare\)/g)].map(([, path]) => path);
    expect(named.length).toBeGreaterThan(0);
    for (const path of named) expect(isPhoneRoute(path), path).toBe(true);
    for (const path of ['/create', '/restore', '/d', '/connect', '/me', '/invite']) expect(named).toContain(path);
  });

  it('adds the pass query without dropping the hash', () => {
    expect(hasAppPass('')).toBe(false);
    expect(hasAppPass('?other=1')).toBe(false);
    expect(hasAppPass('?coasys_app=1')).toBe(true);
    expect(withAppPass('/d#coasys:device:1:x')).toBe('/d?coasys_app=1#coasys:device:1:x');
    expect(withAppPass('/create/?coasys_app=1')).toBe('/create/?coasys_app=1');
    expect(withAppPass('/me?x=1#a')).toBe('/me?x=1&coasys_app=1#a');
  });
});
