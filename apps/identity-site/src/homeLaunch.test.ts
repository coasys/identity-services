import { afterEach, describe, expect, it, vi } from 'vitest';

import { whoseStart } from './homeLaunch';

const shell = globalThis as { __coasysLaunchReady?: Promise<void>; __coasysOpeningLink?: boolean };
afterEach(() => {
  delete shell.__coasysLaunchReady;
  delete shell.__coasysOpeningLink;
});

describe('whose the start page is', () => {
  it('a person’s or a visitor’s, by what the browser holds, where no app is around it', async () => {
    expect(await whoseStart(async () => 'phone')).toBe('own');
    expect(await whoseStart(async () => 'linked')).toBe('own');
    expect(await whoseStart(async () => 'nothing')).toBe('visitor');
  });

  it('a link’s, which the app is opening: no key is looked for', async () => {
    shell.__coasysLaunchReady = Promise.resolve().then(() => void (shell.__coasysOpeningLink = true));
    const holds = vi.fn(async () => 'phone' as const);
    expect(await whoseStart(holds)).toBe('link');
    expect(holds).not.toHaveBeenCalled();
  });

  it('a link’s, also when it comes while the key is looked for', async () => {
    const holds = async () => {
      shell.__coasysOpeningLink = true;
      return 'phone' as const;
    };
    expect(await whoseStart(holds)).toBe('link');
  });
});
