/**
 * Cloudflare Turnstile. Facts from https://developers.cloudflare.com/turnstile/ (read 2026-12-22):
 * a token lives 300 seconds; siteverify refuses a second use, but only once the first has spread
 * through Cloudflare's network, so check.ts keeps its own record of used tokens.
 */
import { CaptchaConfigError, type CaptchaProvider, type CaptchaVerdict, type CaptchaWidget } from './provider';

const ORIGIN = 'https://challenges.cloudflare.com';
export const SITEVERIFY_URL = `${ORIGIN}/turnstile/v0/siteverify`;
/** How old a solved challenge may be. */
export const MAX_AGE_MS = 300_000;
/** How far Cloudflare's clock may be ahead of ours. */
const MAX_SKEW_MS = 60_000;
const TIMEOUT_MS = 5_000;

/** Turnstile's public test keys (site and secret), e.g. `1x00000000000000000000AA`. */
export const isTurnstileTestKey = (key: string) => /^[123]x0{16,}[A-F]{2}$/.test(key);

export interface TurnstileOptions {
  secret: string;
  /** The host the widget page is served from. */
  hostname: string;
  action: string;
  /**
   * With a test secret, siteverify answers hostname `example.com`, no action and no cdata, and
   * every token is the same. Only `success` and the age can be checked then.
   */
  testKey?: boolean;
  fetcher?: typeof fetch;
  now?: () => number;
}

interface SiteverifyAnswer {
  success?: unknown;
  hostname?: unknown;
  action?: unknown;
  cdata?: unknown;
  challenge_ts?: unknown;
  'error-codes'?: unknown;
}

const invalid = (reason: string): CaptchaVerdict => ({ kind: 'invalid', reason });
const unavailable = (reason: string): CaptchaVerdict => ({ kind: 'unavailable', reason });

export class Turnstile implements CaptchaProvider {
  readonly uniqueTokens: boolean;

  constructor(private readonly options: TurnstileOptions) {
    this.uniqueTokens = !options.testKey;
  }

  async verify(token: string, binding: string): Promise<CaptchaVerdict> {
    const { secret, hostname, action, testKey, fetcher, now = Date.now } = this.options;
    let answer: SiteverifyAnswer;
    try {
      const init: RequestInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The person's IP address (`remoteip`) is optional and left out.
        body: JSON.stringify({ secret, response: token }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      };
      // workerd refuses a `fetch` called with another `this`: call it bare.
      const response = await (fetcher ? fetcher(SITEVERIFY_URL, init) : fetch(SITEVERIFY_URL, init));
      // A bad secret answers 400 with JSON too, so the body decides, not the status.
      const body: unknown = await response.json();
      if (typeof body !== 'object' || body === null) return unavailable('unreadable answer');
      answer = body;
    } catch (e) {
      return unavailable((e as Error).name);
    }

    if (answer.success !== true) {
      const codes = Array.isArray(answer['error-codes']) ? answer['error-codes'].map(String) : [];
      const tokenIsBad = ['missing-input-response', 'invalid-input-response', 'timeout-or-duplicate'];
      // Anything else (a bad secret, an internal error, a new code) is not the person's fault.
      return codes.length > 0 && codes.every((code) => tokenIsBad.includes(code))
        ? invalid(codes.join(','))
        : unavailable(codes.join(',') || 'no error code');
    }

    const age = typeof answer.challenge_ts === 'string' ? now() - Date.parse(answer.challenge_ts) : NaN;
    if (!(age <= MAX_AGE_MS && age >= -MAX_SKEW_MS)) return invalid('age');
    if (testKey) return { kind: 'ok' };
    if (answer.hostname !== hostname) return invalid('hostname');
    if (answer.action !== action) return invalid('action');
    if (answer.cdata !== binding) return invalid('binding');
    return { kind: 'ok' };
  }
}

/** The browser half: `renderCaptcha` for the widget page. */
export function turnstileWidget(siteKey: string): CaptchaWidget {
  if (!/^\dx[A-Za-z0-9_-]{10,100}$/.test(siteKey)) {
    throw new CaptchaConfigError('CAPTCHA=turnstile needs TURNSTILE_SITE_KEY');
  }
  return {
    scriptOrigins: [ORIGIN],
    frameOrigins: [ORIGIN],
    script: `
const renderCaptcha = (() => {
  let api = null;
  const load = (nonce) => (api ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '${ORIGIN}/turnstile/v0/api.js?render=explicit';
    script.nonce = nonce;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('load')));
    script.onerror = () => { script.remove(); reject(new Error('load')); };
    document.head.append(script);
  }).catch((e) => { api = null; throw e; }));
  return async (element, options, on, nonce) => {
    const turnstile = await load(nonce);
    if (!on.current()) return () => {};
    const id = turnstile.render(element, {
      sitekey: '${siteKey}',
      action: options.action,
      cData: options.binding,
      theme: options.theme,
      language: options.language,
      size: options.size,
      'response-field': false,
      callback: on.token,
      'expired-callback': on.expired,
      'timeout-callback': on.expired,
      'before-interactive-callback': on.interactive,
      'unsupported-callback': () => on.error('unsupported'),
      'error-callback': (code) => { on.error(String(code)); return true; },
    });
    return () => turnstile.remove(id);
  };
})();`,
  };
}
