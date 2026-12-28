import { describe, expect, it } from 'vitest';

import { bridgeGuardMessage, UNSAFE_BRIDGE, userAgentMajor } from './bridgeGuard';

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
