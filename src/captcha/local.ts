/**
 * A captcha that needs no network, for a local development stack (`CAPTCHA=local`).
 *
 * It proves nothing about the person: the widget hands a token to anyone who clicks. It exists so
 * that a stack on one machine runs the real widget-page flow. config.ts therefore allows it only
 * where no mail can leave.
 *
 * A token is `id.expiry.mac`: a random id, the expiry in ms since the epoch, and an HMAC-SHA256
 * (base64url) over the id, the expiry and the binding. The binding is not in the token: the
 * verifier gets it from the request, so a token works for one binding only.
 */
import { CaptchaConfigError, type CaptchaProvider, type CaptchaVerdict, type CaptchaWidget } from './provider';

/** How long a token works. */
export const LOCAL_TOKEN_TTL_MS = 5 * 60_000;
/** The path the widget posts the binding to. The widget page's own host answers it. */
export const LOCAL_TOKEN_PATH = '/api/captcha/local/token';

const encoder = new TextEncoder();

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

async function mac(secret: string, id: string, expiry: string, binding: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const message = `coasys:captcha:local:v1\n${id}\n${expiry}\n${binding}`;
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message))));
}

/** Compares in constant time, so a forged mac cannot be found byte by byte. */
function sameText(a: string, b: string): boolean {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ (y[i] ?? 0);
  return diff === 0;
}

export interface LocalCaptchaOptions {
  secret: string;
  now?: () => number;
}

const invalid = (reason: string): CaptchaVerdict => ({ kind: 'invalid', reason });

export class LocalCaptcha implements CaptchaProvider {
  readonly uniqueTokens = true;

  constructor(private readonly options: LocalCaptchaOptions) {}

  /** A token for `binding`. */
  async issue(binding: string): Promise<{ token: string; expiresAt: number }> {
    const { secret, now = Date.now } = this.options;
    const id = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const expiresAt = now() + LOCAL_TOKEN_TTL_MS;
    const expiry = String(expiresAt);
    return { token: `${id}.${expiry}.${await mac(secret, id, expiry, binding)}`, expiresAt };
  }

  async verify(token: string, binding: string): Promise<CaptchaVerdict> {
    const { secret, now = Date.now } = this.options;
    const parts = token.split('.');
    if (parts.length !== 3) return invalid('format');
    const [id, expiry, given] = parts;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !/^\d{1,16}$/.test(expiry)) return invalid('format');
    if (!sameText(given, await mac(secret, id, expiry, binding))) return invalid('mac');
    if (now() > Number(expiry)) return invalid('expired');
    return { kind: 'ok' };
  }
}

/**
 * The HMAC key: `LOCAL_CAPTCHA_SECRET`, else `VOUCH_SECRET` (wrangler.toml has a development value
 * for it). At least 32 characters.
 */
export function localSecret(env: { LOCAL_CAPTCHA_SECRET?: string; VOUCH_SECRET?: string }): string {
  const secret = env.LOCAL_CAPTCHA_SECRET || env.VOUCH_SECRET;
  if (!secret || secret.length < 32) {
    throw new CaptchaConfigError('CAPTCHA=local needs LOCAL_CAPTCHA_SECRET or VOUCH_SECRET, at least 32 characters');
  }
  return secret;
}

/** The browser half: a button that fetches a token from the widget page's own host. */
export function localWidget(): CaptchaWidget {
  return {
    scriptOrigins: [],
    frameOrigins: [],
    connectSelf: true,
    script: `
const renderCaptcha = async (element, options, on) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = "I'm a person";
  let timer = 0;
  const reset = () => {
    clearTimeout(timer);
    button.disabled = false;
    button.textContent = "I'm a person";
  };
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const response = await fetch('${LOCAL_TOKEN_PATH}', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ binding: options.binding }),
        credentials: 'omit',
        cache: 'no-store',
      });
      const body = await response.json();
      if (!response.ok || typeof body.token !== 'string') throw new Error('token');
      if (!on.current()) return;
      button.textContent = 'Checked';
      timer = setTimeout(() => { reset(); on.expired(); }, Math.max(0, body.expiresAt - Date.now()));
      on.token(body.token);
    } catch {
      reset();
      on.error('token');
    }
  });
  element.append(button);
  return () => { clearTimeout(timer); button.remove(); };
};`,
  };
}
