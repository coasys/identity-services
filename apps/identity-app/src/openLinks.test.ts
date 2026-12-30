import { beforeEach, describe, expect, it } from 'vitest';

import { openingLink, whoseStart } from '../../identity-site/src/homeLaunch';
import { openLinks } from './openLinks';

const A = 'https://dev.coasys.id/d#coasys:device:1:aaa';
const B = 'https://dev.coasys.id/invite#host=garden.example';
const pathOf = (url: string) => url.replace('https://dev.coasys.id', '');

/** What the system does with one app process: `launch` is its launch link; each page is a new document. */
function phone(launch?: string) {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  } as unknown as Storage;

  /** A document at `at`. `went` is where it asked to go, in order: a browser follows the last one. */
  function load({ at = '/', markOf, launchLink = async () => launch }: { at?: string; markOf?: (url: string) => Promise<string>; launchLink?: () => Promise<string | undefined> } = {}) {
    delete (globalThis as { __coasysOpeningLink?: boolean }).__coasysOpeningLink;
    const went: string[] = [];
    let event!: (url: string) => void;
    const ready = openLinks({
      launchLink,
      onLink: (listener) => void (event = listener),
      takes: (url) => url.startsWith('https://dev.coasys.id/'),
      follow: (url) => pathOf(url) !== at && !!went.push(pathOf(url)),
      storage,
      markOf,
    });
    (globalThis as { __coasysLaunchReady?: Promise<void> }).__coasysLaunchReady = ready;
    /** The start page of a phone that holds an ID, as `home.ts` runs it. */
    const start = async (holds: () => Promise<'phone'> = async () => 'phone') => {
      if ((await whoseStart(holds)) === 'own') went.push('/me');
    };
    return { went, ready, start, event: (url: string) => event(url) };
  }
  return { load };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const never = () => new Promise<never>(() => undefined);

beforeEach(() => delete (globalThis as { __coasysOpeningLink?: boolean }).__coasysOpeningLink);

describe('a link that opens the app, and the start page', () => {
  it('only the link wins when it comes as an event, with no launch link and a mark that is late', async () => {
    const page = phone().load({ markOf: never });
    page.event(A);
    await page.start();
    await settle();
    expect(page.went).toEqual([pathOf(A)]);
  });

  it('only the link wins when it comes while the start page looks for the ID', async () => {
    const page = phone().load({ markOf: never });
    let found!: () => void;
    const start = page.start(() => new Promise((resolve) => (found = () => resolve('phone'))));
    await page.ready;
    await settle();
    page.event(A);
    found();
    await start;
    expect(page.went).toEqual([pathOf(A)]);
  });

  it('reserves the page in the same turn as the event', () => {
    const page = phone().load({ markOf: never, launchLink: never });
    expect(openingLink()).toBe(false);
    page.event(A);
    expect(openingLink()).toBe(true);
    expect(page.went).toEqual([pathOf(A)]);
  });

  it('is no reason to leave the start page for an address that the app does not take', async () => {
    const page = phone().load();
    page.event('org.other.app://x');
    await page.start();
    expect(page.went).toEqual(['/me']);
  });

  it('is followed once when both ways bring it, whichever is first', async () => {
    for (const late of [true, false]) {
      let answer!: (url: string) => void;
      const app = phone(A);
      const page = app.load({ launchLink: () => new Promise((resolve) => (answer = resolve)) });
      if (late) page.event(A);
      answer(A);
      await page.start();
      await settle();
      expect(page.went, String(late)).toEqual([pathOf(A)]);
      // The next page gets the same launch link again, and stays.
      const next = app.load({ at: '/me' });
      await next.ready;
      expect(next.went).toEqual([]);
    }
  });

  it('gives way to a newer one: a phone that goes on naming the first launch link does not lead back to it', async () => {
    const app = phone(A);
    await app.load().ready;
    const running = app.load({ at: pathOf(A) });
    await running.ready;
    running.event(B);
    await settle();
    expect(running.went).toEqual([pathOf(B)]);
    const next = app.load({ at: pathOf(B) });
    await next.ready;
    expect(next.went).toEqual([]);
  });

  it('leaves the start page to the person when nothing opened the app, also when the system does not answer', async () => {
    const quiet = phone().load();
    await quiet.start();
    expect(quiet.went).toEqual(['/me']);
    const broken = phone().load({ launchLink: () => Promise.reject(new Error('no plugin')) });
    await broken.start();
    expect(broken.went).toEqual(['/me']);
  });
});
