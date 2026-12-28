import { describe, expect, it } from 'vitest';
import { routeDeepLink } from './deepLink';

const CODE = 'coasys:device:1:fake-device-string';

describe('routeDeepLink', () => {
  it('keeps the fragment on the bundled /d page', () => {
    expect(routeDeepLink(`https://dev.coasys.id/d#${CODE}`)).toBe(`/d#${CODE}`);
    expect(routeDeepLink(`https://dev.coasys.id/d/#${CODE}`)).toBe(`/d#${CODE}`);
  });

  it('routes /d with no fragment', () => {
    expect(routeDeepLink('https://dev.coasys.id/d')).toBe('/d');
    expect(routeDeepLink('https://dev.coasys.id/d/')).toBe('/d');
  });

  it('refuses another host, another path, and a non-https scheme', () => {
    expect(routeDeepLink(`https://coasys.id/d#${CODE}`)).toBeUndefined();
    expect(routeDeepLink(`https://dev.coasys.id/o#${CODE}`)).toBeUndefined();
    expect(routeDeepLink(`https://dev.coasys.id/downloads`)).toBeUndefined();
    expect(routeDeepLink(`https://dev.coasys.id/email/done`)).toBeUndefined();
    expect(routeDeepLink(`http://dev.coasys.id/d#${CODE}`)).toBeUndefined();
    expect(routeDeepLink(`coasys://link#${CODE}`)).toBeUndefined();
    expect(routeDeepLink('not a url')).toBeUndefined();
  });
});
