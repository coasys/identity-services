import { describe, expect, it } from 'vitest';
import development from '../../identity-site/config/development.json';
import config from '../capacitor.config';
import manifest from '../android/app/src/main/AndroidManifest.xml?raw';
import plist from '../ios/App/App/Info.plist?raw';
import strings from '../android/app/src/main/res/values/strings.xml?raw';
import { APP_LINK_HOSTS, APP_LINK_PAGES, APP_SCHEME, routeDeepLink } from './deepLink';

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

describe('the scheme of the app, for the browser on the same phone', () => {
  it('opens the two pages with the fragment, and says that a browser waits only where the link does', () => {
    expect(routeDeepLink(`${APP_SCHEME}://d?here=1#${CODE}`)).toBe(`/d?here=1#${CODE}`);
    expect(routeDeepLink(`${APP_SCHEME}://d#${CODE}`)).toBe(`/d#${CODE}`);
    expect(routeDeepLink(`${APP_SCHEME}://d/?here=1#${CODE}`)).toBe(`/d?here=1#${CODE}`);
    expect(routeDeepLink(`${APP_SCHEME}://invite?here=1#host=garden.example`)).toBe('/invite?here=1#host=garden.example');
  });

  it('takes no invite with a secret, which another app could have read: only the site’s own https link brings one', () => {
    for (const fragment of ['host=garden.example&secret=s3cret', 'host=garden.example&token=t', 'secret=s3cret', 'host=a&host=b'])
      expect(routeDeepLink(`${APP_SCHEME}://invite#${fragment}`), fragment).toBeUndefined();
    expect(routeDeepLink('https://dev.coasys.id/invite#host=garden.example&secret=s3cret')).toBe(
      '/invite#host=garden.example&secret=s3cret',
    );
  });

  it('opens no other page and takes nothing else of the link', () => {
    for (const rest of ['', 'me', 'restore#change', 'd/x', '/evil.example/d', 'evil.example/d', '../me', 'd/../me#remove', 'user@d'])
      expect(routeDeepLink(`${APP_SCHEME}://${rest}`), rest).toBeUndefined();
    expect(routeDeepLink(`${APP_SCHEME}://d?here=2&coasys_app=1&x=y#${CODE}`)).toBe(`/d#${CODE}`);
    expect(routeDeepLink(`${APP_SCHEME}.evil://d#${CODE}`)).toBeUndefined();
    expect(routeDeepLink(`other.app://d#${CODE}`)).toBeUndefined();
    // An https link is no browser that waits.
    expect(routeDeepLink(`https://dev.coasys.id/d?here=1#${CODE}`)).toBe(`/d#${CODE}`);
  });

  it('has one name in the site, the app and both systems', () => {
    expect(APP_SCHEME).toBe(config.appId);
    expect(development.appScheme).toBe(APP_SCHEME);
    expect(strings).toContain(`<string name="custom_url_scheme">${APP_SCHEME}</string>`);
    expect(manifest).toContain('<data android:scheme="@string/custom_url_scheme" />');
    expect(plist).toMatch(/<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>\$\(PRODUCT_BUNDLE_IDENTIFIER\)<\/string>/);
  });
});
