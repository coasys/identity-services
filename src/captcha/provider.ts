/**
 * The captcha in front of `email/start`: no mail leaves before a provider has confirmed a token.
 *
 * A provider is a `CaptchaProvider` (the server check) and a `CaptchaWidget` (what the widget page
 * in page.ts loads). Cloudflare Turnstile is the first; a self-hosted one replaces it by
 * implementing both and adding a case to config.ts.
 */
import { sha256 } from './hash';

/** The one action a token may be for. Turnstile takes at most 32 of `[A-Za-z0-9_-]`. */
export const CAPTCHA_ACTION = 'email-start';

export type CaptchaVerdict =
  | { kind: 'ok' }
  /** The token is not good: forged, expired, used, or made for something else. */
  | { kind: 'invalid'; reason: string }
  /** The provider could not be asked. The check stays closed. */
  | { kind: 'unavailable'; reason: string };

export interface CaptchaProvider {
  /** Whether each token differs, so that a second use can be refused (false only for test keys). */
  readonly uniqueTokens: boolean;
  /** Asks the provider about `token`, which must have been made for `binding`. Never throws. */
  verify(token: string, binding: string): Promise<CaptchaVerdict>;
}

/** What the widget page needs to show a provider's widget. */
export interface CaptchaWidget {
  /** The only origins the page may load scripts and frames from. */
  scriptOrigins: string[];
  frameOrigins: string[];
  /** Whether the widget calls the page's own host (`connect-src 'self'`). Only the local one does. */
  connectSelf?: boolean;
  /** Page script: defines `renderCaptcha` (see page.ts). */
  script: string;
}

export class CaptchaConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CaptchaConfigError';
  }
}

/**
 * What a token is made for: the DID, and a nonce the client makes for each attempt.
 *
 * The widget gets only this hash (as Turnstile's `cData`), so the provider, which sees the
 * person's IP address, does not learn which identity it belongs to.
 */
export async function captchaBinding(did: string, nonce: string): Promise<string> {
  const hash = await sha256(`coasys:captcha:v1\n${nonce}\n${did}`);
  return btoa(String.fromCharCode(...hash))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
