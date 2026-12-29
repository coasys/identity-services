import { describe, expect, it } from 'vitest';
import { captchaPageFromEnv, type CaptchaEnv } from './config';
import { CaptchaConfigError } from './provider';

const IOS = 'capacitor://coasys-id.invalid';
const base = {
  CAPTCHA: 'turnstile',
  TURNSTILE_SITE_KEY: '0x4AAAAAAAexample',
  CAPTCHA_PAGE_ORIGIN: 'https://check.coasys.id',
} as const;
const envOf = (ENVIRONMENT: string, CAPTCHA_SITE_ORIGINS: string): CaptchaEnv => ({ ...base, ENVIRONMENT, CAPTCHA_SITE_ORIGINS });

describe('who may frame the captcha page: the iOS app origin', () => {
  it('is accepted in development, beside an https origin, as written', () => {
    for (const environment of ['dev', 'development']) {
      const page = captchaPageFromEnv(envOf(environment, `https://dev.coasys.id, ${IOS}`));
      expect(page?.siteOrigins, environment).toEqual(['https://dev.coasys.id', IOS]);
    }
  });

  it('is refused in staging and production', () => {
    for (const environment of ['staging', 'production']) {
      expect(() => captchaPageFromEnv(envOf(environment, `https://coasys.id, ${IOS}`)), environment).toThrow(CaptchaConfigError);
    }
  });

  it('is refused when it is localhost, has a path or a wildcard, even in development', () => {
    for (const bad of ['capacitor://localhost', `${IOS}/x`, 'capacitor://*.invalid', 'ionic://coasys-id.invalid']) {
      expect(() => captchaPageFromEnv(envOf('dev', `https://dev.coasys.id, ${bad}`)), bad).toThrow(CaptchaConfigError);
    }
  });
});
