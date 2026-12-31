/** The captcha settings: which provider checks a token, and who may frame the widget page. */
import { exactListedOrigin } from '../middleware/cors';
import { CAPTCHA_ACTION, CaptchaConfigError, type CaptchaProvider, type CaptchaWidget } from './provider';
import { LocalCaptcha, localSecret, localWidget } from './local';
import { isTurnstileTestKey, Turnstile, turnstileWidget } from './turnstile';

export interface CaptchaEnv {
  ENVIRONMENT: string;
  EMAIL_SENDER?: string;
  CAPTCHA?: string;
  LOCAL_CAPTCHA_SECRET?: string;
  VOUCH_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  CAPTCHA_PAGE_ORIGIN?: string;
  CAPTCHA_SITE_ORIGINS?: string;
}

const isDevelopment = (env: CaptchaEnv) => env.ENVIRONMENT === 'development';

/** Development with the log sender: no mail can leave, so a captcha that proves nothing is safe. */
const noMailCanLeave = (env: CaptchaEnv) => isDevelopment(env) && env.EMAIL_SENDER === 'log';

/**
 * The provider `CAPTCHA` names; null for `off`. There is no default. `off`, `local` (a captcha
 * served by this Worker that proves nothing) and Turnstile's public test keys, which pass
 * everything, work only where no mail can leave: in development with the log sender.
 */
export function captchaFromEnv(env: CaptchaEnv): CaptchaProvider | null {
  switch (env.CAPTCHA) {
    case 'turnstile': {
      const secret = env.TURNSTILE_SECRET_KEY;
      if (!secret) throw new CaptchaConfigError('CAPTCHA=turnstile needs TURNSTILE_SECRET_KEY');
      const testKey = isTurnstileTestKey(secret);
      if (testKey && !noMailCanLeave(env)) {
        throw new CaptchaConfigError('a Turnstile test key works only in development with EMAIL_SENDER=log');
      }
      const page = captchaPageFromEnv(env)!;
      return new Turnstile({ secret, hostname: new URL(page.origin).hostname, action: CAPTCHA_ACTION, testKey });
    }
    case 'local': {
      if (!noMailCanLeave(env)) {
        throw new CaptchaConfigError('CAPTCHA=local works only in development with EMAIL_SENDER=log');
      }
      return new LocalCaptcha({ secret: localSecret(env) });
    }
    case 'off':
      if (!noMailCanLeave(env)) {
        throw new CaptchaConfigError('CAPTCHA=off works only in development with EMAIL_SENDER=log');
      }
      return null;
    default:
      throw new CaptchaConfigError('CAPTCHA must be turnstile (or off or local, in development with EMAIL_SENDER=log)');
  }
}

export interface CaptchaPageConfig {
  /** The page's own origin. Never one of `siteOrigins`. */
  origin: string;
  /** The origins that may frame the page and get its messages. */
  siteOrigins: string[];
  widget: CaptchaWidget;
}

/** `value` as an exact origin: https, or http on a loopback host in development. */
function exactOrigin(name: string, value: string, env: CaptchaEnv): string {
  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch {
    // Reported below.
  }
  const loopback = url && ['localhost', '127.0.0.1'].includes(url.hostname);
  const secure = url?.protocol === 'https:' || (url?.protocol === 'http:' && loopback && isDevelopment(env));
  if (!url || !secure || url.origin !== value || url.hostname.includes('*')) {
    throw new CaptchaConfigError(`${name} must hold exact https origins, without a path`);
  }
  return url.origin;
}

/** The local development run (`development`) and the deployed dev Worker (`dev`). Never staging or production. */
const isDevWorker = (env: CaptchaEnv) => env.ENVIRONMENT === 'development' || env.ENVIRONMENT === 'dev';

/**
 * An origin that may frame the page: as `exactOrigin`, or, on a dev Worker only, `capacitor://<host name>` of the
 * Coasys ID iOS app (the page posts its result to it).
 */
function siteOrigin(value: string, env: CaptchaEnv): string {
  if (isDevWorker(env) && exactListedOrigin(value)?.startsWith('capacitor://')) return value;
  return exactOrigin('CAPTCHA_SITE_ORIGINS', value, env);
}

/** The widget page's configuration (public values only); null with `CAPTCHA=off`. */
export function captchaPageFromEnv(env: CaptchaEnv): CaptchaPageConfig | null {
  if (env.CAPTCHA === 'off') return null;
  if (env.CAPTCHA !== 'turnstile' && env.CAPTCHA !== 'local') throw new CaptchaConfigError('CAPTCHA is not set');
  if (env.CAPTCHA === 'local' && !noMailCanLeave(env)) {
    throw new CaptchaConfigError('CAPTCHA=local works only in development with EMAIL_SENDER=log');
  }
  const origin = exactOrigin('CAPTCHA_PAGE_ORIGIN', env.CAPTCHA_PAGE_ORIGIN ?? '', env);
  const siteOrigins = (env.CAPTCHA_SITE_ORIGINS ?? '')
    .split(/[\s,]+/)
    .filter((entry) => entry !== '')
    .map((entry) => siteOrigin(entry, env));
  if (siteOrigins.length === 0) throw new CaptchaConfigError('CAPTCHA_SITE_ORIGINS is not set');
  // The whole point of the page: the provider's script never runs where a key lives.
  if (siteOrigins.includes(origin)) {
    throw new CaptchaConfigError('CAPTCHA_PAGE_ORIGIN must not be one of CAPTCHA_SITE_ORIGINS');
  }
  if (env.CAPTCHA === 'local') return { origin, siteOrigins, widget: localWidget() };
  const siteKey = env.TURNSTILE_SITE_KEY ?? '';
  if (isTurnstileTestKey(siteKey) && !isDevelopment(env)) {
    throw new CaptchaConfigError('a Turnstile test key works only in development');
  }
  return { origin, siteOrigins, widget: turnstileWidget(siteKey) };
}
