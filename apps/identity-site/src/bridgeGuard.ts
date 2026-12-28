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
