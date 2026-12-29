import { afterEach, describe, expect, it } from 'vitest';

import { shouldSkipHome } from './homeLaunch';

afterEach(() => sessionStorage.clear());

describe('the start page after a link', () => {
  it('skips / only on the page load that is opening a link', () => {
    sessionStorage.setItem('coasys-app-launch', 'https://dev.coasys.id/d#coasys:device:1:x');
    expect(shouldSkipHome(true)).toBe(true);
    expect(shouldSkipHome(false)).toBe(false);
  });

  it('does not skip when this visit did not open a link', () => {
    expect(shouldSkipHome(false)).toBe(false);
    sessionStorage.setItem('coasys-app-launch', 'pending');
    expect(shouldSkipHome(false)).toBe(false);
  });
});
