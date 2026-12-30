import { beforeEach, describe, expect, it } from 'vitest';

import shell from './appShell.ts?raw';
import { isFollowed, keepMark, markOf } from './launchLink';

const INVITE = 'https://dev.coasys.id/invite#host=garden.example&secret=s3cret-test-value';

describe('the marks of the links that were followed', () => {
  // Not the global one: only newer versions of Node have it.
  let kept: Map<string, string>;
  let storage: Storage;
  beforeEach(() => {
    kept = new Map();
    storage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    } as unknown as Storage;
  });

  it('know each link again, also after others', async () => {
    const [one, two] = [await markOf(INVITE), await markOf(`${INVITE}2`)];
    expect(isFollowed(one, storage)).toBe(false);
    keepMark(one, storage);
    expect(isFollowed(two, storage)).toBe(false);
    keepMark(two, storage);
    keepMark(one, storage);
    expect([one, two].map((mark) => isFollowed(mark, storage))).toEqual([true, true]);
    expect(storage.getItem('coasys-app-launch')).toBe(`${one} ${two}`);
  });

  it('keep nothing of a link: its fragment may hold the secret of an invite', async () => {
    keepMark(await markOf(INVITE), storage);
    expect(kept.size).toBe(1);
    expect(storage.getItem('coasys-app-launch')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('are the only thing that the app shell keeps', () => {
    expect(shell).not.toMatch(/(session|local)Storage\s*\.\s*setItem/);
  });
});
