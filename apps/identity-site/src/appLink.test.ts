import { describe, expect, it } from 'vitest';

import { isHere, phoneApp } from './appLink.ts';

const SITE = 'https://coasys.test';
const windowAt = (origin: string, mobile = true) =>
  ({ location: { origin, search: '' }, navigator: { userAgentData: { mobile } }, localStorage }) as unknown as Window;

describe('the way to the app on the same phone', () => {
  const app = phoneApp({ site: SITE, appScheme: 'org.test.id' }, windowAt(SITE))!;

  it('is the same link as in the QR code, under the scheme of the app', () => {
    expect(app.link(`${SITE}/d#coasys:device:1:abc`, true)).toBe('org.test.id://d?here=1#coasys:device:1:abc');
    expect(app.link(`${SITE}/invite#host=https%3A%2F%2Fgarden.example`, false)).toBe(
      'org.test.id://invite#host=https%3A%2F%2Fgarden.example',
    );
    expect(app.open).toBe('org.test.id://');
  });

  it.each([
    ['the secret of an operator’s invite', '/invite#host=https%3A%2F%2Fgarden.example&secret=s3cret'],
    ['an empty secret', '/invite#host=garden.example&secret='],
    ['a field nobody has said is public', '/invite#host=garden.example&token=t0ken'],
    ['a second host', '/invite#host=garden.example&host=other.example'],
    ['an invite with no host', '/invite#secret=s3cret'],
    ['a bot’s one-time offer', '/d#coasys:offer:1:abc'],
    ['any other text at the scan page', '/d#secret=s3cret'],
    ['a device code with something after it', '/d#coasys:device:1:abc&secret=s3cret'],
    ['another page', '/restore#change'],
    ['a page below one of them', '/invite/x#host=garden.example'],
  ])('is never made for %s: another app can take the scheme', (_, path) => {
    for (const here of [true, false]) expect(app.link(`${SITE}${path}`, here)).toBeUndefined();
  });

  it('carries only what was read as public, not the text of the link', () => {
    const link = app.link(`${SITE}/invite?q=s3cret#host=https%3A%2F%2Fme%3As3cret%40garden.example%2Fs3cret%3Fs3cret`, false);
    expect(link).toBe('org.test.id://invite#host=https%3A%2F%2Fgarden.example');
  });

  it('is there only on a phone, on the site itself and where the build has an app', () => {
    expect(phoneApp({ site: SITE }, windowAt(SITE))).toBeUndefined();
    expect(phoneApp({ site: SITE, appScheme: 'org.test.id' }, windowAt(SITE, false))).toBeUndefined();
    // Inside the app itself, which has an origin of its own.
    expect(phoneApp({ site: SITE, appScheme: 'org.test.id' }, windowAt('capacitor://coasys-id.invalid'))).toBeUndefined();
  });

  it('reads the mark of the waiting browser, and nothing else for it', () => {
    expect(['?here=1', '?coasys_app=1&here=1'].map(isHere)).toEqual([true, true]);
    expect(['', '?here', '?here=yes', '?there=1'].map(isHere)).toEqual([false, false, false, false]);
  });
});
