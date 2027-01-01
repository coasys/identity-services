import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { base58, linkStore, mePage, phoneWithIdentity, unbase58 } from '../tests/linkStore.ts';
import { person } from '../tests/page.ts';
import { memoryBrowserKeyVault, memoryMasterVault } from '../tests/vault.ts';
import { isDeviceLink, openDeviceLink } from './approveLink.ts';
import { forget, linkStatus, makeKey } from './browserKey.ts';
import { liveKeys } from './browsers.ts';
import { browserSigner, pageSigner } from './browserSigner.ts';
import { CameraError } from './camera.ts';
import { type LoginAsk, NeedsLink, type WebSigner } from './frame.ts';
import { browserName, runLink } from './link.ts';
import { Stage } from './look/parts.ts';
import { idGroups } from './look/parts.ts';
import { runApprovePage } from './screens/approve.ts';
import { Screen } from './screens/connect.ts';
import { runLinkPage } from './screens/link.ts';
import { type MePageDeps, runMePage } from './screens/me.ts';
import type { Executor } from './session.ts';

const ORIGIN = 'https://coasys.test';

/** What `checkMessage` refuses with. The wasm makes no ticket for an app's key that a test could send. */
const refusal = vi.hoisted(() => ({ reason: '' }));
vi.mock('@coasys/identity-wasm', async (original) => {
  const real = await original<typeof import('@coasys/identity-wasm')>();
  return {
    ...real,
    checkMessage: (...args: Parameters<typeof real.checkMessage>) => {
      const checked: unknown = real.checkMessage(...args);
      if (refusal.reason) throw { code: 'link', reason: refusal.reason, detail: '' };
      return checked;
    },
  };
});

/** The device string of a browser's link, as an app would show it: the same keys, `kind: "device"`. */
function asApp(link: string): string {
  const text = link.split('#')[1];
  const prefix = 'coasys:device:1:';
  const device = JSON.parse(unbase58(text.slice(prefix.length))) as { kind: string };
  expect(device.kind).toBe('sign-in');
  return prefix + base58(JSON.stringify({ ...device, kind: 'device' }));
}

/** The computer's page and the phone's page over one store. The phone's camera sees the code `scanned`. */
async function world() {
  const net = linkStore();
  onTestFinished(net.close);
  const phone = await phoneWithIdentity(net);
  const kept = memoryBrowserKeyVault();
  const master = memoryMasterVault();
  const codes: string[] = [];
  const clock = { offset: 0 };
  const go = vi.fn();

  const computer = async () => {
    const root = document.createElement('div');
    await Promise.race([
      runLinkPage({
        stage: new Stage(root),
        masterVault: master.vault,
        vault: kept.vault,
        store: net.store,
        unlink: (key) => forget(kept.vault, key.signMultikey),
        hint: 'Firefox on Linux',
        origin: ORIGIN,
        run: (run) =>
          runLink({
            ...run,
            now: () => Date.now() + clock.offset,
            sleep: async () => undefined,
            onCode: (link) => {
              codes.push(link);
              run.onCode(link);
            },
          }),
      }),
      vi.waitFor(() => expect(root.childElementCount).toBeGreaterThan(0)),
    ]);
    return { root, ...person(root) };
  };
  const phonePage = async (
    opened?: string,
    scan = async (_v: HTMLVideoElement, onText: (t: string) => void) => {
      onText(codes.at(-1)!);
      return () => undefined;
    },
  ) => {
    const root = document.createElement('div');
    await runApprovePage({
      stage: new Stage(root),
      vault: phone.vault,
      store: net.store,
      record: phone.record,
      opened,
      scan,
      site: ORIGIN,
      go,
    });
    return { root, ...person(root) };
  };
  /** Both pages, up to the point where the phone asks for the code. */
  const toCode = async () => {
    const pc = await computer();
    await vi.waitFor(() => expect(codes).toHaveLength(1));
    const mobile = await phonePage();
    await mobile.press('Scan the code');
    await pc.press('Yes, it’s mine');
    await mobile.sees('Type the code');
    await vi.waitFor(() => expect(pc.root.querySelector('.match')).not.toBeNull());
    return { pc, mobile, code: pc.root.querySelector('.match')!.textContent };
  };
  return { net, phone, kept, master, codes, clock, go, computer, phonePage, toCode };
}

describe('linking a browser', () => {
  it('links the computer when the person types its code on the phone', async () => {
    const w = await world();
    const pc = await w.computer();
    await pc.sees('Use your ID in this browser');
    expect(pc.root.querySelector('img.qr')).not.toBeNull();
    const mobile = await w.phonePage();
    // The warning is there before the scan.
    expect(mobile.text()).toContain('another browser');
    await mobile.press('Scan the code');

    // The computer names the identity first; until the person agrees it claims nothing and shows no code.
    await pc.sees('Is this your ID?');
    await mobile.sees('Look at the computer');
    expect(pc.text()).toContain(idGroups(w.phone.scid));
    expect(mobile.text()).toContain(idGroups(w.phone.scid));
    expect(pc.root.querySelector('.match')).toBeNull();
    expect([...w.net.offers.values()].some((o) => o.state === 'claimed')).toBe(false);
    await pc.press('Yes, it’s mine');

    await mobile.sees('Firefox on Linux');
    await vi.waitFor(() => expect(pc.root.querySelector('.match')).not.toBeNull());
    const code = pc.root.querySelector('.match')!.textContent;
    expect(mobile.text()).not.toContain(code);
    expect(w.kept.saved()).toBeUndefined();
    mobile.type(code.toLowerCase());
    await mobile.press('Add this browser');
    await mobile.sees('Browser added');
    await pc.sees('This browser is linked');
    expect(w.kept.saved()).toMatchObject({ scid: w.phone.scid, keyId: 'd2' });
    expect((await linkStatus(w.kept.vault, w.net.store)).state).toBe('linked');
  });

  it('adds nothing for a wrong code, takes no second one, and tells the computer', async () => {
    const w = await world();
    const { pc, mobile, code } = await w.toCode();
    mobile.type(code === 'AAA AAA' ? 'BBB BBB' : 'AAA AAA');
    await mobile.press('Add this browser');
    await mobile.sees('That code doesn’t match the one on the computer');
    expect(mobile.root.querySelector('input')).toBeNull();
    await pc.sees('Your phone didn’t approve');
    // Event 0 and the phone's own key.
    expect(w.net.logs.get(w.phone.scid)).toHaveLength(2);
    // The first offer was for the phone's own key.
    expect([...w.net.offers.values()].map((o) => o.state)).toEqual(['spent', 'cancelled']);
    expect(w.kept.saved()).toBeUndefined();
  });

  it('deletes the offer when the phone cancels, and the computer says so', async () => {
    const w = await world();
    const { pc, mobile } = await w.toCode();
    await mobile.press('Cancel');
    await mobile.sees('Linking cancelled');
    await pc.sees('Your phone didn’t approve');
    // Event 0 and the phone's own key.
    expect(w.net.logs.get(w.phone.scid)).toHaveLength(2);
  });

  it('claims nothing when the person says on the computer that the identity is not theirs', async () => {
    const w = await world();
    const pc = await w.computer();
    const mobile = await w.phonePage();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    await mobile.press('Scan the code');
    await pc.press('No');
    await pc.sees('Linking cancelled');
    await new Promise((r) => setTimeout(r, 20));
    expect([...w.net.offers.values()].some((o) => o.state === 'claimed')).toBe(false);
    await mobile.press('Cancel');
  });

  it('ends a code nobody scanned after five minutes, and shows a new one on request', async () => {
    const w = await world();
    const pc = await w.computer();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    w.clock.offset = 301_000;
    await pc.sees('This code expired');
    w.clock.offset = 0;
    await pc.press('Show a new code');
    await vi.waitFor(() => expect(w.codes).toHaveLength(2));
    expect(w.codes[1]).not.toBe(w.codes[0]);
    await pc.press('Cancel');
    await pc.sees('Linking cancelled');
  });

  it('says that the code ran out when the computer slept past its end during a call', async () => {
    const w = await world();
    w.net.fail('GET /v1/inbox');
    const pc = await w.computer();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    w.clock.offset = 301_000;
    await pc.sees('This code expired');
  });

  it('goes on after a lost call to the store, on both sides', async () => {
    const w = await world();
    w.net.fail('GET /v1/inbox');
    const { pc, mobile, code } = await w.toCode();
    w.net.fail(`POST /v1/logs/${w.phone.scid}/events`);
    mobile.type(code);
    await mobile.press('Add this browser');
    await mobile.sees('Couldn’t save the link');
    await mobile.press('Try again');
    await mobile.sees('Browser added');
    await pc.sees('This browser is linked');
    expect(w.net.logs.get(w.phone.scid)).toHaveLength(3);
  });

  it('keeps the key another tab linked while the phone approved, and says so', async () => {
    const w = await world();
    const { pc, mobile, code } = await w.toCode();
    const other = { ...(await makeKey()), scid: 'did:scid:other', keyId: 'd7' };
    w.kept.set(other);
    mobile.type(code);
    await mobile.press('Add this browser');
    await mobile.sees('Browser added');
    await pc.sees('This browser has an ID now');
    expect(w.kept.saved()).toBe(other);
  });

  it('saves no linked key next to an ID another tab set up meanwhile', async () => {
    const w = await world();
    const { pc, mobile, code } = await w.toCode();
    w.master.set({ scid: 'did:scid:other' } as never);
    mobile.type(code);
    await mobile.press('Add this browser');
    await mobile.sees('Browser added');
    await pc.sees('This browser has an ID now');
    expect(w.kept.saved()).toBeUndefined();
  });

  it('claims nothing when another tab put an ID here before the person said yes', async () => {
    const w = await world();
    const pc = await w.computer();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    const mobile = await w.phonePage();
    await mobile.press('Scan the code');
    await pc.sees('Is this your ID?');
    w.master.set({ scid: 'did:scid:other' } as never);
    await pc.press('Yes, it’s mine');
    await pc.sees('This browser has an ID now');
    expect([...w.net.offers.values()].some((o) => o.state === 'claimed')).toBe(false);
    await mobile.press('Cancel');
  });
});

describe('a code or an offer that is for an app', () => {
  /** The phone in front of an app's code. `sent`: what the store has heard of it since. */
  async function appWorld() {
    const w = await world();
    await w.computer();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    const mobile = await w.phonePage(undefined, async (_video, onText) => {
      onText(asApp(w.codes[0]));
      return () => undefined;
    });
    await mobile.press('Scan the code');
    await mobile.sees('Do everything in your name?');
    const before = w.net.calls.length;
    const sent = () => w.net.calls.slice(before);
    const offers = () => [...w.net.offers.values()].filter((o) => o.state !== 'spent');
    return { ...w, mobile, sent, offers };
  }

  it('on the phone: asks before it sends anything, and takes no yes without the tick', async () => {
    const { mobile, sent, offers } = await appWorld();
    const text = mobile.text();
    for (const said of ['This code is from an app', 'write, sign and join', 'on a web page', 'stays on this phone'])
      expect(text).toContain(said);
    // The way on is no main button, and the box is not ticked.
    const go = [...mobile.root.querySelectorAll('button')].find((b) => b.textContent === 'Allow this app')!;
    expect(go.classList.contains('main')).toBe(false);
    const box = mobile.root.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    expect(box.checked).toBe(false);
    await mobile.press('Allow this app');
    await mobile.press('Allow this app');
    expect(mobile.text()).toContain('Do everything in your name?');
    expect(document.activeElement).toBe(box);
    expect(sent()).toEqual([]);
    await mobile.press('Stop');
    await mobile.sees('Is the computer in front of you?');
    expect(sent()).toEqual([]);
    expect(offers()).toEqual([]);
  });

  it('on the phone: after the yes, opens the offer of a device for that key, and not of a browser', async () => {
    const { mobile, offers } = await appWorld();
    mobile.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    await mobile.press('Allow this app');
    await mobile.sees('Look at the computer');
    expect(offers().map((o) => (o.signed.offer as { kind?: string }).kind)).toEqual(['device']);
    await mobile.press('Cancel');
    await mobile.sees('Nothing was linked.');
    await vi.waitFor(() => expect(offers().every((o) => o.state === 'cancelled')).toBe(true));
  });

  it('on the phone: a code in a link is never an app’s, so nobody can send one', async () => {
    const w = await world();
    await w.computer();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    const mobile = await w.phonePage(`${ORIGIN}/d#${asApp(w.codes[0])}`);
    await mobile.press('Yes, it’s in front of me');
    await mobile.sees('That isn’t a Coasys link code.');
    expect(mobile.text()).not.toContain('act as you');
    expect([...w.net.offers.values()].filter((o) => o.state !== 'spent')).toEqual([]);
  });

  it('on the phone: opens nothing for another kind than the person was asked about', async () => {
    const w = await world();
    await w.computer();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    const deps = { vault: w.phone.vault, store: w.net.store };
    const reason = (text: string, kind: 'sign-in' | 'device') =>
      openDeviceLink(deps, text, kind).then(
        () => 'opened',
        (failure: { reason?: string }) => failure.reason,
      );
    expect(await reason(asApp(w.codes[0]), 'sign-in')).toBe('NotASignIn');
    expect(await reason(w.codes[0], 'device')).toBe('NotAnApp');
    expect([...w.net.offers.values()].filter((o) => o.state !== 'spent')).toEqual([]);
  });

  it('on the computer: ends the link, claims nothing and keeps no key', async () => {
    const w = await world();
    const pc = await w.computer();
    refusal.reason = 'NotASignInOffer';
    const mobile = await w.phonePage();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    await mobile.press('Scan the code');
    await pc.sees('This link is for an app');
    refusal.reason = '';
    expect([...w.net.offers.values()].some((o) => o.state === 'claimed')).toBe(false);
    expect(w.kept.saved()).toBeUndefined();
    await pc.press('Show a new code');
    await vi.waitFor(() => expect(w.codes).toHaveLength(2));
    await pc.press('Cancel');
    await mobile.press('Cancel');
  });

  it('on the computer: a message that fails another check is no ticket, and the page waits on', async () => {
    const w = await world();
    const pc = await w.computer();
    refusal.reason = 'BadSignature';
    const mobile = await w.phonePage();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    await mobile.press('Scan the code');
    await mobile.sees('Look at the computer');
    await new Promise((r) => setTimeout(r, 50));
    refusal.reason = '';
    expect(pc.text()).toContain('Waiting for your phone…');
    await mobile.press('Cancel');
    await pc.press('Cancel');
  });
});

describe('the phone page', () => {
  it('says before the scan, and again before the code, that the link only signs in on web pages', async () => {
    const w = await world();
    const intro = await w.phonePage();
    expect(intro.text()).toContain('on web pages only');
    const { pc, mobile } = await w.toCode();
    expect(mobile.text()).toContain('on web pages only');
    await mobile.press('Cancel');
    await pc.sees('Your phone didn’t approve');
  });

  it('does nothing with a link its camera opened until the person has read the warning and goes on', async () => {
    const w = await world();
    await w.computer();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    const before = w.net.calls.filter((c) => c.includes('/offers')).length;
    const mobile = await w.phonePage(w.codes[0]);
    expect(mobile.text()).toContain('another browser');
    expect(mobile.text()).toContain('in front of you');
    await new Promise((r) => setTimeout(r, 20));
    expect(w.net.calls.filter((c) => c.includes('/offers'))).toHaveLength(before);
    await mobile.press('Yes, it’s in front of me');
    await mobile.sees('Look at the computer');
  });

  it('has no field to paste a link into, and refuses what is no device link', async () => {
    const w = await world();
    const mobile = await w.phonePage();
    expect(mobile.root.querySelector('input,textarea')).toBeNull();
    const wrong = await w.phonePage(`${ORIGIN}/d#coasys:offer:1:abc`);
    expect(wrong.text()).toContain('isn’t a Coasys link code');
    expect(isDeviceLink('https://coasys.id/d#coasys:device:1:abc')).toBe(true);
    expect(isDeviceLink('https://coasys.id/d?x#coasys:device:1:abc')).toBe(false);
    expect(isDeviceLink('https://example.org')).toBe(false);
  });

  it('takes the code of a host to its own page for one, and sends nothing before', async () => {
    const w = await world();
    const stop = vi.fn();
    const mobile = await w.phonePage(undefined, async (_video, onText) => {
      onText(`${ORIGIN}/invite#host=https%3A%2F%2Fgarden.example&secret=s3cret&name=Friend`);
      return stop;
    });
    const before = w.net.calls.length;
    await mobile.press('Scan the code');
    await vi.waitFor(() => expect(w.go).toHaveBeenCalledOnce());
    // Made again from what was read, on the page this app has: nothing else of the code gets there.
    expect(w.go).toHaveBeenCalledWith('/invite#host=https%3A%2F%2Fgarden.example&secret=s3cret');
    expect(stop).toHaveBeenCalled();
    expect(w.net.calls).toHaveLength(before);
  });

  it.each([
    ['another site', 'https://coasys.example/invite#host=garden.example'],
    ['a name that only begins like the site', `${ORIGIN}.evil.example/invite#host=garden.example`],
    ['the site as a user name', 'https://coasys.test@evil.example/invite#host=garden.example'],
    ['no TLS', 'http://coasys.test/invite#host=garden.example'],
    ['another page of the site', `${ORIGIN}/restore#host=garden.example`],
    ['a page below it', `${ORIGIN}/invite/x#host=garden.example`],
    ['no host', `${ORIGIN}/invite#secret=s`],
    ['a script', 'javascript:alert(1)//invite#host=garden.example'],
  ])('opens no page for a code of %s', async (_, text) => {
    const w = await world();
    const mobile = await w.phonePage(undefined, async (_video, onText) => {
      onText(text);
      return () => undefined;
    });
    await mobile.press('Scan the code');
    await mobile.sees('That isn’t a Coasys link code.');
    expect(w.go).not.toHaveBeenCalled();
  });

  it('keeps scanning past another QR code, and stops the camera on Cancel', async () => {
    const w = await world();
    const stop = vi.fn();
    const mobile = await w.phonePage(undefined, async (_video, onText) => {
      onText('https://example.org');
      return stop;
    });
    await mobile.press('Scan the code');
    await mobile.sees('That isn’t a Coasys link code.');
    expect(stop).not.toHaveBeenCalled();
    await mobile.press('Cancel');
    expect(stop).toHaveBeenCalled();
  });

  it.each([
    ['denied', 'The camera is blocked'],
    ['none', 'no camera this page can use'],
    ['failed', 'didn’t start'],
  ] as const)('says what to do when the camera is %s', async (kind, text) => {
    const w = await world();
    const mobile = await w.phonePage(undefined, () => Promise.reject(new CameraError(kind)));
    await mobile.press('Scan the code');
    await mobile.sees(text);
  });

  it('sends a device with no identity away', async () => {
    const w = await world();
    const root = document.createElement('div');
    await runApprovePage({
      stage: new Stage(root),
      vault: memoryMasterVault().vault,
      store: w.net.store,
      record: w.phone.record,
      opened: 'x',
      site: ORIGIN,
    });
    expect(root.textContent).toContain('No ID on this phone');
    expect(w.net.calls).toEqual([]);
  });

  it('refuses a code of another store', async () => {
    const w = await world();
    await w.computer();
    await vi.waitFor(() => expect(w.codes).toHaveLength(1));
    const other = Object.assign(Object.create(w.net.store) as typeof w.net.store, { base: 'https://other.test' });
    await expect(openDeviceLink({ vault: w.phone.vault, store: other }, w.codes[0], 'sign-in')).rejects.toMatchObject({
      reason: 'OtherStore',
    });
    expect(w.net.offers.size).toBe(0);
  });
});

describe('a person’s own page', () => {
  async function linkedWorld() {
    const w = await world();
    const { mobile, pc, code } = await w.toCode();
    mobile.type(code);
    await mobile.press('Add this browser');
    await pc.sees('This browser is linked');
    await mobile.sees('Browser added');
    expect(mobile.root.querySelector('[role=alert]')).toBeNull();
    return w;
  }

  it('names the browsers this phone linked, and Remove ends the computer’s link', async () => {
    const w = await linkedWorld();
    const root = document.createElement('div');
    await runMePage(mePage(w.net, w.phone, new Stage(root)));
    const list = person(root);
    expect(list.text()).toContain('Firefox on Linux');
    // The phone's own line says so, and offers no Remove.
    expect(list.text()).toContain('This phone');
    expect(list.text()).toContain('You added Firefox on Linux');
    await list.open('This phone');
    expect([...root.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Back',
      'Remove this ID from this phone',
    ]);
    await list.press('Back');
    await list.open('Firefox on Linux');
    await list.press('Remove it');
    await list.sees('Firefox on Linux was removed.');
    expect(list.text()).toContain('You removed a browser');
    expect(await liveKeys(w.net.store, w.phone.scid)).toMatchObject([{ id: 'd1' }]);

    const pc = await w.computer();
    await pc.sees('This browser was removed from your ID.');
    expect(pc.root.querySelector('img.qr')).not.toBeNull();
    expect(w.kept.saved()).toBeUndefined();
    await pc.press('Cancel');
  });

  it('lists the browser without its name, and can still remove it, when the record does not load', async () => {
    const w = await linkedWorld();
    w.net.fail('GET /v1/private');
    const root = document.createElement('div');
    await runMePage(mePage(w.net, w.phone, new Stage(root)));
    const list = person(root);
    expect(list.text()).toContain('The names didn’t load');
    await list.open('A browser (d2)');
    await list.sees('Remove it');
    await list.press('Keep it');
    await list.sees('Firefox on Linux');
  });

  describe('Add a host', () => {
    async function addHost(over: Partial<MePageDeps> = {}) {
      const w = await world();
      const root = document.createElement('div');
      const go = vi.fn();
      await runMePage({ ...mePage(w.net, w.phone, new Stage(root)), site: ORIGIN, go, ...over });
      const page = { root, ...person(root) };
      await page.press('Add a host');
      return { page, go };
    }

    it.each([
      ['garden.example', '/invite#host=https%3A%2F%2Fgarden.example'],
      [' https://garden.example:8443/x?y ', '/invite#host=https%3A%2F%2Fgarden.example%3A8443'],
      [`${ORIGIN}/invite#host=garden.example&secret=s3cret`, '/invite#host=https%3A%2F%2Fgarden.example&secret=s3cret'],
    ])('takes %s to the page that asks about the host', async (typed, path) => {
      const { page, go } = await addHost();
      page.type(typed);
      await page.press('Continue');
      expect(go).toHaveBeenCalledExactlyOnceWith(path);
    });

    it('says what an address looks like, goes nowhere without one, and keeps what was typed', async () => {
      const { page, go } = await addHost();
      page.type('http://garden.example');
      await page.press('Continue');
      expect(page.text()).toContain('Enter a host address, like host.example.');
      expect(page.root.querySelector('input')!.value).toBe('http://garden.example');
      expect(go).not.toHaveBeenCalled();
      await page.press('Back');
      await page.sees('Your devices');
    });

    it('names an example only where the build has one, and fills it in only on a press', async () => {
      const without = await addHost();
      expect([...without.page.root.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Continue', 'Back']);
      const { page, go } = await addHost({ exampleHost: 'dev.host.example' });
      expect(page.root.querySelector('input')!.value).toBe('');
      await page.press('Use dev.host.example');
      expect(page.root.querySelector('input')!.value).toBe('dev.host.example');
      expect(go).not.toHaveBeenCalled();
    });

    it('is not on a linked computer, which can add none', async () => {
      const w = await linkedWorld();
      const root = document.createElement('div');
      await runMePage({ ...mePage(w.net, w.phone, new Stage(root)), vault: memoryMasterVault().vault, linked: w.kept.vault });
      expect(root.textContent).toContain('To add or remove a device, use your phone.');
      expect([...root.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Add a host');
    });
  });

  it('unlinks on the computer itself', async () => {
    const w = await linkedWorld();
    const pc = await w.computer();
    await pc.press('Remove from this browser');
    await pc.sees('Removed from this browser');
    expect(w.kept.saved()).toBeUndefined();
  });

  describe('signing in with the linked key', () => {
    const ask = (): LoginAsk => ({
      request: { codeChallenge: 'pkce', app: { appId: 'we' } } as never,
      app: { origin: 'https://coasys.app', name: 'Coasys', callbacks: ['https://coasys.app/'] },
      origin: 'https://coasys.app',
      capabilities: [],
      host: 'host.example',
      mayAdd: true,
      screen: new Screen(new Stage(document.createElement('div'))),
      nowSeconds: 1_700_000_000,
    });
    const host = (refusal?: string) =>
      ({
        sessionChallenge: vi.fn(async () => ({ challenge: 'ch', executor: 'did:key:zExec' }) as never),
        loginWithKeyForWeb: vi.fn(async () => {
          if (refusal) throw new Error(refusal);
          return { code: 'code-1' };
        }),
        hostJoin: vi.fn(),
        close: vi.fn(),
      }) as unknown as Executor;

    it('signs a web statement with this browser’s key', async () => {
      const w = await linkedWorld();
      const executor = host();
      const signer = browserSigner({
        vault: w.kept.vault,
        store: w.net.store,
        executor: () => executor,
      });
      const key = w.kept.saved()!;
      expect(await signer.login(ask())).toEqual({
        executor: 'https://host.example',
        code: 'code-1',
        did: `did:scid:coasys:1:${w.phone.scid}`,
      });
      const [proof] = vi.mocked(executor.loginWithKeyForWeb).mock.calls[0];
      expect(proof.statement).toMatchObject({
        key: key.signMultikey,
        client: { kind: 'web', origin: 'https://coasys.app' },
      });
      const renewed = await signer.renew({
        origin: 'https://coasys.app',
        executor: 'https://host.example',
        challenge: { challenge: 'c2', executor: 'did:key:zExec' } as never,
        grantId: 'g1',
        nowSeconds: 1_700_000_000,
      });
      expect(renewed.statement).toMatchObject({ purpose: 'renew', key: key.signMultikey, grant: 'g1' });
    });

    it('sends the person to the phone for a host that does not know them, and joins nothing', async () => {
      const w = await linkedWorld();
      const executor = host('login refused: not-known');
      const signer = browserSigner({ vault: w.kept.vault, store: w.net.store, executor: () => executor });
      await expect(signer.login(ask())).rejects.toMatchObject({ code: 'host-unknown' });
      expect(executor.hostJoin).not.toHaveBeenCalled();
    });

    it('signs nothing once the link is over, and asks to link again', async () => {
      const w = await linkedWorld();
      const executor = host();
      const signer = browserSigner({ vault: w.kept.vault, store: w.net.store, executor: () => executor });
      const { id } = (await liveKeys(w.net.store, w.phone.scid)).find((key) => key.browser)!;
      const root = document.createElement('div');
      await runMePage(mePage(w.net, w.phone, new Stage(root)));
      const list = person(root);
      await list.open('Firefox on Linux');
      await list.press('Remove it');
      await list.sees('was removed.');
      expect(w.kept.saved()!.keyId).toBe(id);
      const failure = await signer.login(ask()).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(NeedsLink);
      expect(String(failure)).toContain('removed from your ID');
      await expect(signer.login(ask())).rejects.toThrow('no ID in this browser');
      expect(executor.sessionChallenge).not.toHaveBeenCalled();
    });
  });
});

it('uses the master key where the page holds it, else the browser’s key', async () => {
  const signer = (code: string): WebSigner => ({
    login: async () => ({ executor: 'x', code, did: 'd' }),
    renew: async () => ({ code }) as never,
  });
  const none = memoryMasterVault().vault;
  const { vault } = await phoneWithIdentity(linkStore());
  const both = [signer('master'), signer('browser')] as const;
  expect((await pageSigner(vault, ...both).login({} as never)).code).toBe('master');
  expect((await pageSigner(none, ...both).login({} as never)).code).toBe('browser');
  expect(await pageSigner(none, ...both).renew({} as never)).toEqual({ code: 'browser' });
});

it('never asks to keep the master key in its claim', async () => {
  const w = await world();
  await w.toCode();
  expect([...w.net.offers.values()][0].claim).toMatchObject({ canKeepMaster: false });
});

it('says on a page that holds the master key that it needs no link', async () => {
  const w = await world();
  const root = document.createElement('div');
  await runLinkPage({
    stage: new Stage(root),
    masterVault: w.phone.vault,
    vault: w.kept.vault,
    store: w.net.store,
    unlink: (key) => forget(w.kept.vault, key.signMultikey),
    hint: '',
    origin: ORIGIN,
  });
  expect(root.textContent).toContain('This browser is already set up');
  expect(w.codes).toEqual([]);
});

it('names a browser by its user agent', () => {
  expect(browserName('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe(
    'Firefox on Linux',
  );
  expect(browserName('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0')).toBe(
    'Edge on Windows',
  );
  expect(browserName('curl')).toBe('A browser');
});
