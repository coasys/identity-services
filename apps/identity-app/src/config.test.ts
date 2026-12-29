import { describe, expect, it } from 'vitest';
import config, { APP_HOST } from '../capacitor.config';
import swift from '../ios/App/App/NativeKeyWrap.swift?raw';

/** The one name that three places must agree on: this config, the Swift bridge, and the Worker's CORS list. */
describe('the app origin', () => {
  it('is its own host name, which no resolver answers', () => {
    expect(APP_HOST).toBe('coasys-id.invalid');
    expect(config.server?.hostname).toBe(APP_HOST);
    expect(config.server?.androidScheme).toBe('https');
  });

  it('loads the files of the app package, goes nowhere else and logs no bridge answer', () => {
    expect(config.server?.url).toBeUndefined();
    expect(config.server?.allowNavigation).toEqual([]);
    expect(config.server?.cleartext).toBeUndefined();
    expect(config.android?.allowMixedContent).toBe(false);
    expect(config.android?.useLegacyBridge).toBe(false);
    expect(config.android?.minWebViewVersion).toBe(137);
    expect(config.loggingBehavior).toBe('none');
  });

  it('is the host the Swift bridge accepts', () => {
    expect(swift).toContain(`url.host == "${APP_HOST}"`);
  });
});
