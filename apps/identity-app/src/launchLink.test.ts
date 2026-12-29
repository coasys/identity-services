import { beforeEach, describe, expect, it } from 'vitest';

import shell from './appShell.ts?raw';
import { isFollowed, keepMark, markOf } from './launchLink';

const INVITE = 'https://dev.coasys.id/invite#host=garden.example&secret=s3cret-test-value';

describe('the marks of the links that were followed', () => {
  beforeEach(() => sessionStorage.clear());

  it('know each link again, also after others', async () => {
    const [one, two] = [await markOf(INVITE), await markOf(`${INVITE}2`)];
    expect(isFollowed(one, sessionStorage)).toBe(false);
    keepMark(one, sessionStorage);
    expect(isFollowed(two, sessionStorage)).toBe(false);
    keepMark(two, sessionStorage);
    keepMark(one, sessionStorage);
    expect([one, two].map((mark) => isFollowed(mark, sessionStorage))).toEqual([true, true]);
    expect(sessionStorage.getItem('coasys-app-launch')).toBe(`${one} ${two}`);
  });

  it('keep nothing of a link: its fragment may hold the secret of an invite', async () => {
    keepMark(await markOf(INVITE), sessionStorage);
    expect(sessionStorage).toHaveLength(1);
    expect(sessionStorage.getItem('coasys-app-launch')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('are the only thing that the app shell keeps', () => {
    expect(shell).not.toMatch(/(session|local)Storage\s*\.\s*setItem/);
  });
});
