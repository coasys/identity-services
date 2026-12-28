import { describe, expect, it } from 'vitest';
import wrangler from '../wrangler.toml?raw';

/** The text of `[env.<name>.vars]`, up to the next table. */
function vars(name: string): string {
  const start = wrangler.indexOf(`[env.${name}.vars]`);
  expect(start, `[env.${name}.vars]`).toBeGreaterThan(-1);
  const next = wrangler.indexOf('\n[', start + 1);
  return wrangler.slice(start, next === -1 ? undefined : next);
}
const line = (text: string, key: string) => text.split('\n').find((l) => l.startsWith(`${key} =`)) ?? '';

describe('who may read the vouch routes from a browser, by environment', () => {
  it('development lists the dev app origin, and no origin shared with other local pages', () => {
    const dev = vars('dev');
    expect(line(dev, 'CORS_ORIGINS')).toBe('CORS_ORIGINS = "https://coasys-id.invalid"');
    expect(dev).not.toMatch(/localhost/i);
  });

  it('staging and production list none, and neither may frame the captcha from a local or dev-app origin', () => {
    for (const name of ['staging', 'production']) {
      const text = vars(name);
      expect(line(text, 'CORS_ORIGINS'), name).toBe('');
      expect(line(text, 'CAPTCHA_SITE_ORIGINS'), name).not.toMatch(/localhost|\.invalid|127\.0\.0\.1/i);
    }
  });
});
