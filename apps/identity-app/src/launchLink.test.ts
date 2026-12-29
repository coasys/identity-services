import { beforeEach, describe, expect, it } from 'vitest';

import shell from './appShell.ts?raw';
import { isNewLink, markLink, settle, starting } from './launchLink';

const INVITE = 'https://dev.coasys.id/invite#host=garden.example&secret=s3cret-test-value';

function memory(): Storage {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    dump: () => JSON.stringify([...kept]),
  } as unknown as Storage;
}
const dump = (storage: Storage) => (storage as unknown as { dump(): string }).dump();

describe('the mark of a link that was followed', () => {
  let storage: Storage;
  beforeEach(() => (storage = memory()));

  it('knows the same link again, and another one from it', async () => {
    expect(await isNewLink(INVITE, storage)).toBe(true);
    await markLink(INVITE, storage);
    expect(await isNewLink(INVITE, storage)).toBe(false);
    expect(await isNewLink(`${INVITE}2`, storage)).toBe(true);
  });

  it('keeps nothing of the link: its fragment may hold the secret of an invite', async () => {
    await markLink(INVITE, storage);
    for (const part of ['s3cret', 'garden', 'secret=', 'coasys.id']) expect(dump(storage)).not.toContain(part);
    expect(dump(storage)).toMatch(/"[0-9a-f]{64}"/);
  });

  it('says that the app is starting until a link or none is known', async () => {
    starting(storage);
    expect(dump(storage)).toContain('pending');
    settle(storage);
    expect(dump(storage)).toBe('[]');
    await markLink(INVITE, storage);
    const marked = dump(storage);
    starting(storage);
    settle(storage);
    expect(dump(storage)).toBe(marked);
  });

  it('is the only thing that the app shell keeps', () => {
    expect(shell).not.toMatch(/(session|local)Storage\s*\.\s*setItem/);
  });
});
