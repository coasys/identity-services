import { describe, expect, it } from 'vitest';

import { bridgeGuardMessage, nativeBridgePage, readBridgeFacts, UNSAFE_BRIDGE, userAgentMajor } from './bridgeGuard';

const OLD = [
  "This phone's WebView is too old for Coasys ID.",
  'Coasys ID needs Android System WebView 137 or newer.',
  "Open Google Play, search for 'Android System WebView' and update it, then open Coasys ID again.",
];

describe('bridgeGuardMessage', () => {
  it('reads the Chrome major version', () => {
    expect(userAgentMajor('Mozilla/5.0 Chrome/124.0.6367.219 Mobile')).toBe(124);
    expect(userAgentMajor('Mozilla/5.0 Chrome/137.0.7204.0 Mobile')).toBe(137);
    expect(userAgentMajor('no token')).toBeNull();
  });

  it('says nothing when this is not the native app, or the bridge is there', () => {
    expect(bridgeGuardMessage(124, false, false)).toBeNull();
    expect(bridgeGuardMessage(137, true, true)).toBeNull();
    expect(bridgeGuardMessage(null, true, true)).toBeNull();
  });

  it('shows the update page when the native app has no bridge', () => {
    const page = bridgeGuardMessage(124, false, true);
    expect(page?.title).toBe('Update Android System WebView');
    expect(page?.lines).toEqual([...OLD, 'This WebView reports Chrome/124.']);
    expect(page?.lines).not.toContain(UNSAFE_BRIDGE);
  });

  it('adds the unsafe sentence when the WebView is 137 or newer and the bridge is missing', () => {
    const page = bridgeGuardMessage(137, false, true);
    expect(page?.lines).toEqual([
      ...OLD,
      'This WebView reports Chrome/137.',
      UNSAFE_BRIDGE,
    ]);
    expect(UNSAFE_BRIDGE).toBe("This phone's WebView cannot keep the key safe. Coasys ID will not run here.");
  });

  it('says when the user agent has no Chrome version', () => {
    const page = bridgeGuardMessage(null, false, true);
    expect(page?.lines.at(-1)).toBe('This WebView did not report a Chrome version.');
  });
});

describe('nativeBridgePage', () => {
  it('does not block iOS: native, no androidBridge, and the webkit bridge is present', () => {
    expect(
      nativeBridgePage({
        major: 18,
        androidBridge: false,
        platform: 'ios',
        webViewServerUrl: true,
        webkitBridge: true,
      }),
    ).toBeNull();
  });

  it('still blocks Android when androidBridge is missing', () => {
    const page = nativeBridgePage({
      major: 124,
      androidBridge: false,
      platform: 'android',
      webViewServerUrl: true,
      webkitBridge: false,
    });
    expect(page?.title).toBe('Update Android System WebView');
    expect(page?.lines).toEqual([...OLD, 'This WebView reports Chrome/124.']);
  });

  it('blocks when the server URL is set and there is no webkit bridge', () => {
    const page = nativeBridgePage({
      major: 137,
      androidBridge: false,
      platform: 'web',
      webViewServerUrl: true,
      webkitBridge: false,
    });
    expect(page?.lines).toContain(UNSAFE_BRIDGE);
  });

  it('says nothing on the web site', () => {
    expect(
      nativeBridgePage({
        major: 137,
        androidBridge: false,
        platform: 'web',
        webViewServerUrl: false,
        webkitBridge: false,
      }),
    ).toBeNull();
  });

  it('reads an iOS window as no page, and an Android window without androidBridge as the update page', () => {
    const ios = nativeBridgePage(
      readBridgeFacts({
        navigator: { userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit' },
        Capacitor: { getPlatform: () => 'ios' },
        WEBVIEW_SERVER_URL: 'capacitor://coasys-id.invalid',
        webkit: { messageHandlers: { bridge: {} } },
      }),
    );
    expect(ios).toBeNull();
    const android = nativeBridgePage(
      readBridgeFacts({
        navigator: { userAgent: 'Mozilla/5.0 Chrome/124.0.0.0 Mobile' },
        Capacitor: { getPlatform: () => 'android' },
        WEBVIEW_SERVER_URL: 'https://coasys-id.invalid',
      }),
    );
    expect(android?.title).toBe('Update Android System WebView');
  });
});
