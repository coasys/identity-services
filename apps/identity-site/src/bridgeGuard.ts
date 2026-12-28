/** Shown when the WebView is new enough to make a key, and the bridge is still not origin-restricted. */
export const UNSAFE_BRIDGE = "This phone's WebView cannot keep the key safe. Coasys ID will not run here.";

const TITLE = 'Update Android System WebView';

const OLD = [
  "This phone's WebView is too old for Coasys ID.",
  'Coasys ID needs Android System WebView 137 or newer.',
  "Open Google Play, search for 'Android System WebView' and update it, then open Coasys ID again.",
];

export interface BridgePage {
  title: string;
  lines: string[];
  /** The Chrome major, or null when the user agent has none. */
  version: string | null;
}

/** The Chrome major version in a user agent, or null when the token is absent. */
export function userAgentMajor(userAgent: string): number | null {
  const match = /Chrome\/(\d+)/.exec(userAgent);
  return match ? Number(match[1]) : null;
}

/**
 * The page to show when this document is the native app and `androidBridge` is missing.
 * Null when this is the web site, or the bridge object is present.
 * No key is made from this result. The caller draws it and stops.
 * Ask this only after `asksAndroidBridge`: iOS has no `androidBridge`.
 */
export function bridgeGuardMessage(
  major: number | null,
  hasBridge: boolean,
  isNative: boolean,
): BridgePage | null {
  if (!isNative || hasBridge) return null;
  const version =
    major === null
      ? 'This WebView did not report a Chrome version.'
      : `This WebView reports Chrome/${major}.`;
  const lines = [...OLD, version];
  if (major !== null && major >= 137) lines.push(UNSAFE_BRIDGE);
  return { title: TITLE, lines, version: major === null ? null : String(major) };
}

/** What this document can see of Capacitor's bridge. */
export interface NativeBridgeFacts {
  major: number | null;
  /** `window.androidBridge` is defined. Android only. */
  androidBridge: boolean;
  /** `Capacitor.getPlatform()`, or `web` when Capacitor is absent. */
  platform: string;
  /** `window.WEBVIEW_SERVER_URL` is a string. Capacitor sets it inside the app. */
  webViewServerUrl: boolean;
  /** `window.webkit.messageHandlers.bridge` is present. Capacitor 9.2.1 sees iOS that way. */
  webkitBridge: boolean;
}

/**
 * Whether to look for `androidBridge`.
 * True on Android (`Capacitor.getPlatform() === 'android'`), and when the WebView server URL is set
 * and there is no iOS bridge. The second case is the fail-closed Android path: removing `androidBridge`
 * makes `getPlatform()` say `web`, and `WEBVIEW_SERVER_URL` is what still marks the app.
 * iOS is native and has no `androidBridge`. Asking there shows this page on every screen.
 */
export function asksAndroidBridge(
  facts: Pick<NativeBridgeFacts, 'platform' | 'webViewServerUrl' | 'webkitBridge'>,
): boolean {
  return facts.platform === 'android' || (facts.webViewServerUrl && !facts.webkitBridge);
}

/** The blocking page for this document, or null when the app may run. */
export function nativeBridgePage(facts: NativeBridgeFacts): BridgePage | null {
  if (!asksAndroidBridge(facts)) return null;
  return bridgeGuardMessage(facts.major, facts.androidBridge, true);
}

interface BridgeHost {
  navigator?: { userAgent?: string };
  androidBridge?: unknown;
  WEBVIEW_SERVER_URL?: unknown;
  webkit?: { messageHandlers?: { bridge?: unknown } };
  Capacitor?: { getPlatform?: () => string };
}

/** The facts `nativeBridgePage` needs, read from this window. */
export function readBridgeFacts(host: BridgeHost = globalThis as BridgeHost): NativeBridgeFacts {
  return {
    major: userAgentMajor(host.navigator?.userAgent ?? ''),
    androidBridge: typeof host.androidBridge !== 'undefined',
    platform: host.Capacitor?.getPlatform?.() ?? 'web',
    webViewServerUrl: typeof host.WEBVIEW_SERVER_URL === 'string',
    webkitBridge: host.webkit?.messageHandlers?.bridge != null,
  };
}
