import { describe, expect, it } from 'vitest';
import manifest from '../android/app/src/main/AndroidManifest.xml?raw';
import { APP_LINK_HOSTS, APP_LINK_PAGES, routeDeepLink } from './deepLink';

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

  it('keeps the fragment on the bundled /invite page, whose person confirms the host', () => {
    const invite = '#host=https%3A%2F%2Fgarden.example&secret=s3cret';
    expect(routeDeepLink(`https://dev.coasys.id/invite${invite}`)).toBe(`/invite${invite}`);
    expect(routeDeepLink(`https://dev.coasys.id/invite/${invite}`)).toBe(`/invite${invite}`);
  });

  it('takes no query along, on either page', () => {
    expect(routeDeepLink(`https://dev.coasys.id/invite?coasys_app=1#host=garden.example`)).toBe('/invite#host=garden.example');
  });

  it('refuses another host, another path, and a non-https scheme', () => {
    expect(routeDeepLink(`https://coasys.id/d#${CODE}`)).toBeUndefined();
    expect(routeDeepLink(`https://dev.coasys.id/o#${CODE}`)).toBeUndefined();
    expect(routeDeepLink(`https://dev.coasys.id/downloads`)).toBeUndefined();
    expect(routeDeepLink(`https://dev.coasys.id/invites#host=garden.example`)).toBeUndefined();
    expect(routeDeepLink(`https://dev.coasys.id/invite/x#host=garden.example`)).toBeUndefined();
    expect(routeDeepLink(`https://coasys.id/invite#host=garden.example`)).toBeUndefined();
    expect(routeDeepLink(`https://dev.coasys.id/email/done`)).toBeUndefined();
    expect(routeDeepLink(`http://dev.coasys.id/d#${CODE}`)).toBeUndefined();
    expect(routeDeepLink(`coasys://link#${CODE}`)).toBeUndefined();
    expect(routeDeepLink('not a url')).toBeUndefined();
  });
});

describe('the Android App Links', () => {
  it('claim exactly the pages that the app opens, by whole path', () => {
    const claimed = [...manifest.matchAll(/android:scheme="https" android:host="([^"]+)" android:(path|pathPrefix)="([^"]+)"/g)]
      .map(([, host, kind, path]) => `${host} ${kind} ${path}`)
      .sort();
    expect(claimed).toEqual(
      APP_LINK_HOSTS.flatMap((host) =>
        APP_LINK_PAGES.flatMap((page) => [`${host} path ${page}`, `${host} pathPrefix ${page}/`]),
      ).sort(),
    );
  });
});
