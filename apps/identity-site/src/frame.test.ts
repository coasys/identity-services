import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cleanCapabilities,
  describeCapabilities,
  type FrameDeps,
  HostIsNew,
  type LoginAsk,
  NeedsLink,
  requestFromQuery,
  startFrame,
  type WebSigner,
} from './frame.ts';
import type { HostList } from './hosts.ts';
import { Stage } from './look/parts.ts';
import { qrDataUri } from './qr.ts';
import { openRegistry, type RegisteredApp, staticRegistry } from './registry.ts';
import { Refused } from './request.ts';
import { Screen } from './screens/connect.ts';
import type { SignupPolicy } from './session.ts';
import { approvedHosts } from './usedHosts.ts';

const APP_ORIGIN = 'https://notes.example';
const APP: RegisteredApp = { origin: APP_ORIGIN, name: 'Notes', callbacks: [`${APP_ORIGIN}/`] };
const HOST = 'https://host.example';
/** The person's list: the host the app names is one of theirs, unless a test says otherwise. */
const option = (name: string) => ({
  name,
  url: `https://${name}.example`,
  address: `${name}.example`,
  onlyThere: false,
});
const MINE: HostList = { options: [option('host')], canAdd: true };
const CAPS = [{ with: { domain: '*', pointers: ['*'] }, can: ['READ'] }];
const request = (over: Record<string, unknown> = {}) => ({
  type: 'connect',
  app: { appId: 'notes', name: 'Page-chosen name', description: 'd' },
  origin: APP_ORIGIN,
  capabilities: CAPS,
  state: 's1',
  codeChallenge: 'pkce',
  host: HOST,
  ...over,
});

/** A frame over two fake windows; `send` delivers a message the way the browser would. */
function setup(
  opts: {
    signer?: WebSigner;
    visible?: (() => Promise<boolean>) | null;
    apps?: RegisteredApp[];
    hosts?: () => Promise<HostList>;
    onboard?: FrameDeps['onboard'];
    unlistedApps?: boolean;
    signup?: (host: string) => Promise<SignupPolicy | undefined>;
    phone?: FrameDeps['phone'];
    firstHost?: string;
    now?: () => number;
  } = {},
) {
  let listener: ((event: MessageEvent) => void) | undefined;
  const host = { postMessage: vi.fn() };
  const self = {
    addEventListener: (_: string, l: (event: MessageEvent) => void) => void (listener = l),
    removeEventListener: () => void (listener = undefined),
  };
  const root = document.createElement('div');
  // A form takes a submit only in a document.
  document.body.append(root);
  const listed = staticRegistry(Object.fromEntries((opts.apps ?? [APP]).map((a) => [a.origin, a.name])));
  const stop = startFrame({
    self: self as unknown as Window,
    host: host as unknown as Window,
    screen: new Screen(new Stage(root)),
    registry: opts.unlistedApps ? openRegistry(listed, 'https://coasys.id') : listed,
    signer: opts.signer,
    hosts: opts.hosts ?? (async () => MINE),
    signup: opts.signup,
    approved: approvedHosts(window.localStorage),
    onboard: opts.onboard,
    visible: opts.visible === undefined ? async () => true : opts.visible,
    now: opts.now ?? (() => 1_700_000_000_000),
    phone: opts.phone,
    firstHost: opts.firstHost,
    sleep: async () => undefined,
  });
  const send = (data: unknown, origin = APP_ORIGIN, source: unknown = host) =>
    listener?.({ source, origin, data } as unknown as MessageEvent);
  const answers = () => host.postMessage.mock.calls.slice(1).map(([message]) => message);
  const settle = () => new Promise((r) => setTimeout(r, 10));
  const click = async () => {
    await press('Sign in');
  };
  const press = async (text: string) => {
    const button = [...root.querySelectorAll('button')].find((b) => b.textContent === text);
    if (!button) throw new Error(`no "${text}" button; the page says: ${root.textContent}`);
    button.click();
    await settle();
  };
  return { send, answers, settle, click, press, root, host, stop };
}

const signer = (
  login: WebSigner['login'] = async () => ({ executor: HOST, code: 'c1', did: 'did:scid:coasys:1:abc' }),
) => ({
  login: vi.fn(login),
  renew: vi.fn(async () => ({ renewed: true }) as never),
});

beforeEach(() => window.localStorage.clear());

describe('the Connect frame', () => {
  it('says ready to anyone, and nothing else', () => {
    const { host } = setup();
    expect(host.postMessage).toHaveBeenCalledWith({ type: 'ready' }, '*');
    expect(host.postMessage).toHaveBeenCalledTimes(1);
  });

  it('refuses without an answer a request from an origin the registry does not list for the app', async () => {
    const s = signer();
    const { send, answers, settle, root } = setup({ signer: s });
    send(request({ origin: 'https://evil.example' }), 'https://evil.example');
    await settle();
    expect(answers()).toEqual([]);
    expect(root.textContent).toContain('Can’t sign in here');
    expect(s.login).not.toHaveBeenCalled();
  });

  it('knows an app by the origin the browser reports and this build’s list, not by what the message says', async () => {
    const s = signer();
    const { send, answers, settle, root } = setup({ signer: s });
    const claims = { origin: APP_ORIGIN, listed: true, app: { appId: 'notes', name: 'Notes', origin: APP_ORIGIN } };
    send(request(claims), 'https://evil.example');
    await settle();
    expect(root.textContent).toContain('Can’t sign in here');
    expect(root.textContent).not.toContain('Notes');
    expect(answers()).toEqual([]);
    expect(s.login).not.toHaveBeenCalled();
  });

  it('takes one request for one window: a later message changes nothing the person sees or agrees to', async () => {
    const s = signer();
    const onboard = vi.fn(async () => undefined);
    const { send, answers, settle, click, root } = setup({ signer: s, onboard });
    send(request());
    await settle();
    const shown = root.innerHTML;
    send(request({ state: 's2', host: 'https://other.example', capabilities: [{ ...CAPS[0], can: ['*'] }] }));
    send({ type: 'renew', state: 's3', executor: HOST, grantId: 'g', challenge: { challenge: 'c' } });
    for (const type of ['approve', 'create', 'remove', 'restore', 'connected']) send({ type, state: 's1', host: HOST });
    await settle();
    expect(root.innerHTML).toBe(shown);
    expect(onboard).toHaveBeenCalledOnce();
    expect(s.login).not.toHaveBeenCalled();
    expect(s.renew).not.toHaveBeenCalled();
    expect(answers()).toEqual([]);
    await click();
    expect(s.login.mock.calls[0][0]).toMatchObject({ host: HOST, capabilities: CAPS });
    expect(answers()).toMatchObject([{ type: 'connected', state: 's1' }]);
  });

  it('refuses a request whose own origin field disagrees with the browser’s', async () => {
    const s = signer();
    const { send, answers, settle } = setup({ signer: s });
    send(request({ origin: 'https://other.example' }));
    await settle();
    expect(answers()).toEqual([]);
    expect(s.login).not.toHaveBeenCalled();
  });

  describe('a host that is not in the person’s list', () => {
    const EVIL = 'https://evil.example';
    const lists: [string, HostList][] = [
      ['the person has hosts', MINE],
      ['the person has none', { options: [], why: 'none', canAdd: true }],
      ['the list did not load', { options: [], why: 'failed', canAdd: true }],
    ];

    it.each(lists)('named by the app takes a step of its own with its whole address: %s', async (_name, list) => {
      const s = signer();
      const f = setup({ signer: s, hosts: async () => list });
      f.send(request({ host: `${EVIL}:8443/path` }));
      await f.settle();
      // It is shown as what it is, and never picked for the person.
      expect(f.root.textContent).toContain('Suggested by the app. It isn’t one of your hosts.');
      expect(f.root.querySelector<HTMLInputElement>(`input[value="${EVIL}:8443"]`)!.checked).toBe(false);
      f.root.querySelector<HTMLInputElement>(`input[value="${EVIL}:8443"]`)!.click();
      await f.press('Sign in');
      expect(s.login).not.toHaveBeenCalled();
      expect(f.root.querySelector('h1')?.textContent).toBe('Add a new host?');
      expect(f.root.querySelector('.address')?.textContent).toBe(`${EVIL}:8443`);
      expect(f.root.textContent).toContain('It becomes one of your devices.');
      // Not by one more click at any place, either.
      await f.press('Add this host');
      expect(s.login).not.toHaveBeenCalled();
      f.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
      await f.press('Add this host');
      expect(s.login.mock.calls[0][0]).toMatchObject({ host: `${EVIL}:8443`, mayAdd: true });
    });

    it('typed by the person takes the same step, and Stop leads back', async () => {
      const s = signer();
      const f = setup({ signer: s });
      f.send(request({ host: undefined }));
      await f.settle();
      await f.press('Use another address');
      f.root.querySelector('input')!.value = 'user@typed.example/x?y';
      await f.press('Sign in');
      // What the person reads is what is dialled.
      expect(f.root.querySelector('.address')?.textContent).toBe('https://typed.example');
      await f.press('Stop');
      expect(f.root.querySelector('h1')?.textContent).toBe('Sign in to Notes?');
      expect(s.login).not.toHaveBeenCalled();
      await f.click();
      expect(s.login.mock.calls[0][0]).toMatchObject({ host: HOST, mayAdd: false });
    });

    it('a host of the list that does not know the person any more takes the step, too', async () => {
      const s = signer();
      s.login.mockRejectedValueOnce(new HostIsNew());
      const f = setup({ signer: s });
      f.send(request());
      await f.settle();
      await f.click();
      expect(f.root.querySelector('h1')?.textContent).toBe('Add a new host?');
      expect(f.answers()).toEqual([]);
      f.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
      await f.press('Add this host');
      expect(s.login.mock.calls.map(([ask]) => (ask as LoginAsk).mayAdd)).toEqual([false, true]);
      expect(f.answers()).toMatchObject([{ type: 'connected' }]);
    });

    it('asks nothing of a new host until the person has said yes to it', async () => {
      const s = signer();
      const signup = vi.fn(async () => 'anyone' as const);
      const f = setup({ signer: s, signup });
      f.send(request({ host: `${EVIL}:8443` }));
      await f.settle();
      f.root.querySelector<HTMLInputElement>(`input[value="${EVIL}:8443"]`)!.click();
      await f.press('Sign in');
      expect(f.root.querySelector('h1')?.textContent).toBe('Add a new host?');
      await f.press('Stop');
      expect(signup).not.toHaveBeenCalled();
      expect(s.login).not.toHaveBeenCalled();
    });

    it('a new host that takes people only by invite says so after the yes, and no sign-in or join is tried', async () => {
      const s = signer();
      const signup = vi.fn(async () => 'by_invite' as const);
      const f = setup({ signer: s, signup });
      f.send(request({ host: `${EVIL}:8443` }));
      await f.settle();
      f.root.querySelector<HTMLInputElement>(`input[value="${EVIL}:8443"]`)!.click();
      await f.press('Sign in');
      expect(signup).not.toHaveBeenCalled();
      f.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
      await f.press('Add this host');
      await f.settle();
      expect(signup).toHaveBeenCalledWith(`${EVIL}:8443`);
      expect(f.root.textContent).toContain('This host needs an invite link from its operator.');
      expect(f.root.querySelector('input[type=checkbox]')).toBeNull();
      await f.press('Back');
      expect(f.root.querySelector('h1')?.textContent).toBe('Sign in to Notes?');
      expect(s.login).not.toHaveBeenCalled();
    });

    it('says what it waits for while the host is asked how it takes people, and asks only after the yes', async () => {
      let answer: (policy: SignupPolicy) => void = () => undefined;
      const signup = vi.fn(() => new Promise<SignupPolicy>((resolve) => void (answer = resolve)));
      const s = signer();
      const f = setup({ signer: s, signup });
      f.send(request({ host: `${EVIL}:8443` }));
      await f.settle();
      f.root.querySelector<HTMLInputElement>(`input[value="${EVIL}:8443"]`)!.click();
      await f.press('Sign in');
      expect(signup).not.toHaveBeenCalled();
      f.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
      await f.press('Add this host');
      expect(signup).toHaveBeenCalledTimes(1);
      expect(f.root.querySelector('h1')?.textContent).toBe('One moment');
      expect(f.root.textContent).toContain('Checking the host…');
      answer('anyone');
      await f.settle();
      expect(s.login.mock.calls.map(([ask]) => (ask as LoginAsk).mayAdd)).toEqual([true]);
    });

    it('a host of the list that lost the person, and takes no one, says so instead of a step that would fail', async () => {
      const s = signer();
      s.login.mockRejectedValueOnce(new HostIsNew());
      const f = setup({ signer: s, signup: async () => 'no_one' });
      f.send(request());
      await f.settle();
      await f.click();
      expect(f.root.textContent).toContain('This host isn’t taking new people.');
      await f.press('Back');
      expect(s.login).toHaveBeenCalledTimes(1);
    });

    it('a name that is no address counts as none', async () => {
      const f = setup({ signer: signer() });
      f.send(request({ host: 'http://evil.example' }));
      await f.settle();
      expect(f.root.textContent).not.toContain('evil');
      expect(f.root.querySelectorAll('input[type=radio]')).toHaveLength(1);
    });
  });

  describe('with the person’s own hosts', () => {
    const open = async (list: HostList, over: Record<string, unknown> = { host: undefined }) => {
      const s = signer();
      const frame = setup({ signer: s, hosts: async () => list });
      frame.send(request(over));
      await frame.settle();
      return { ...frame, host: () => (s.login.mock.calls[0]?.[0] as LoginAsk | undefined)?.host };
    };

    it('picks the first and lets the person take another; no address is typed', async () => {
      const f = await open({ options: [option('garden'), option('attic')], canAdd: false });
      expect(f.root.querySelector('.from')).not.toBeNull();
      expect(f.root.querySelector('input[type=text]')).toBeNull();
      const radios = [...f.root.querySelectorAll<HTMLInputElement>('input[type=radio]')];
      expect(radios.map((r) => r.checked)).toEqual([true, false]);
      radios[1].click();
      radios[1].dispatchEvent(new Event('change'));
      expect(f.host()).toBeUndefined();
      await f.press('Sign in');
      expect(f.host()).toBe('https://attic.example');
    });

    it('shows the only host there is and waits for the click', async () => {
      const f = await open({ options: [option('garden')], canAdd: false });
      expect(f.root.textContent).toContain('garden.example');
      expect(f.host()).toBeUndefined();
      await f.press('Sign in');
      expect(f.host()).toBe('https://garden.example');
    });

    it('picks the host the app names when it is the person’s own, and offers the others too', async () => {
      const f = await open({ options: [option('garden'), option('host')], canAdd: false }, {});
      const radios = [...f.root.querySelectorAll<HTMLInputElement>('input[type=radio]')];
      expect(radios.map((r) => [r.value, r.checked])).toEqual([
        ['https://garden.example', false],
        [HOST, true],
      ]);
      await f.press('Sign in');
      expect(f.host()).toBe(HOST);
    });

    describe('a host the app names and the person approved for it before', () => {
      const list: HostList = { options: [option('garden'), option('host')], canAdd: false };
      const named = async (
        over: { approvedFor?: string; login?: WebSigner['login']; asks?: unknown; kept?: typeof CAPS } = {},
      ) => {
        approvedHosts(window.localStorage).add(over.approvedFor ?? APP_ORIGIN, HOST, over.kept ?? CAPS);
        const s = signer(over.login);
        const f = setup({ signer: s, hosts: async () => list });
        f.send(request(over.asks ? { capabilities: over.asks } : {}));
        await f.settle();
        return { s, f };
      };

      it('signs in at once, with no host to pick', async () => {
        const { s, f } = await named();
        expect(f.root.querySelector('input[type=radio]')).toBeNull();
        expect(s.login).toHaveBeenCalledOnce();
        expect(s.login.mock.calls[0][0]).toMatchObject({ host: HOST, mayAdd: false });
        expect(f.answers()).toMatchObject([{ type: 'connected', state: 's1', executor: HOST }]);
      });

      it('shows the picker when nobody approved the host', async () => {
        const s = signer();
        const f = setup({ signer: s, hosts: async () => list });
        f.send(request());
        await f.settle();
        expect(s.login).not.toHaveBeenCalled();
        expect(f.root.querySelector('input[type=radio]')).not.toBeNull();
      });

      it('shows the picker when the person approved it for another app only', async () => {
        const { s, f } = await named({ approvedFor: 'https://other.example' });
        expect(s.login).not.toHaveBeenCalled();
        expect(f.root.querySelector('input[type=radio]')).not.toBeNull();
      });

      it('signs in at once for a subset of the capabilities it was approved for', async () => {
        const kept = [...CAPS, { with: { domain: 'perspective', pointers: ['p1', 'p2'] }, can: ['READ', 'UPDATE'] }];
        const { s, f } = await named({
          kept,
          asks: [{ with: { domain: 'perspective', pointers: ['p2', 'p1'] }, can: ['UPDATE', 'READ'] }],
        });
        expect(f.root.querySelector('input[type=radio]')).toBeNull();
        expect(s.login).toHaveBeenCalledOnce();
      });

      it('shows the picker when the app now asks for more than it was approved for', async () => {
        const { s, f } = await named({ asks: [{ with: { domain: '*', pointers: ['*'] }, can: ['READ', 'UPDATE'] }] });
        expect(s.login).not.toHaveBeenCalled();
        expect(f.root.querySelector('input[type=radio]')).not.toBeNull();
      });

      it('keeps only the last consent: a narrower sign-in replaces what was approved', async () => {
        const store = approvedHosts(window.localStorage);
        store.add(APP_ORIGIN, HOST, [{ with: { domain: '*', pointers: ['*'] }, can: ['*'] }]);
        store.add(APP_ORIGIN, HOST, CAPS);
        expect(store.allows(APP_ORIGIN, HOST, [{ with: { domain: '*', pointers: ['*'] }, can: ['*'] }])).toBe(false);
      });

      it('shows the picker for an entry of the old format, and still renews for it', async () => {
        window.localStorage.setItem('coasys-approved-hosts', JSON.stringify({ [APP_ORIGIN]: [HOST] }));
        const s = signer();
        const f = setup({ signer: s, hosts: async () => list });
        f.send(request());
        await f.settle();
        expect(s.login).not.toHaveBeenCalled();
        expect(f.root.querySelector('input[type=radio]')).not.toBeNull();
        expect(approvedHosts(window.localStorage).has(APP_ORIGIN, HOST)).toBe(true);
        const g = setup({ signer: s });
        g.send({ type: 'renew', state: 's2', executor: HOST, grantId: 'g1', challenge: { challenge: 'ch', executor: 'e' } });
        await g.settle();
        expect(s.renew).toHaveBeenCalledOnce();
      });

      it('shows the picker with a note that names the host when it did not answer', async () => {
        let calls = 0;
        const { s, f } = await named({
          login: async (ask) => {
            if (calls++ === 0) throw new Error('offline');
            return { executor: ask.host, code: 'c1', did: 'did:scid:coasys:1:abc' };
          },
        });
        expect(s.login).toHaveBeenCalledOnce();
        expect(f.answers()).toEqual([]);
        expect(f.root.textContent).toContain('Couldn’t sign in at host.example.');
        expect(f.root.querySelector('input[type=radio]')).not.toBeNull();
        await f.press('Sign in');
        expect(f.answers()).toMatchObject([{ type: 'connected' }]);
      });

      it('denies, with no picker, when the window is covered', async () => {
        approvedHosts(window.localStorage).add(APP_ORIGIN, HOST, CAPS);
        const s = signer();
        const f = setup({ signer: s, hosts: async () => list, visible: async () => false });
        f.send(request());
        await f.settle();
        expect(s.login).not.toHaveBeenCalled();
        expect(f.answers()).toEqual([{ type: 'denied', state: 's1', reason: 'covered' }]);
      });

      it('shows the picker without that note when the host only lost the key', async () => {
        const { f } = await named({
          login: async () => {
            throw new HostIsNew();
          },
        });
        expect(f.root.textContent).not.toContain('Couldn’t sign in at');
        expect(f.root.querySelector('input[type=radio]')).not.toBeNull();
      });

      it('shows the picker when the host lost the person’s key', async () => {
        let calls = 0;
        const { s, f } = await named({
          login: async (ask) => {
            if (calls++ === 0) throw new HostIsNew();
            return { executor: ask.host, code: 'c1', did: 'did:scid:coasys:1:abc' };
          },
        });
        expect(s.login).toHaveBeenCalledOnce();
        expect(f.answers()).toEqual([]);
        expect(f.root.querySelector('input[type=radio]')).not.toBeNull();
        await f.press('Sign in');
        expect(s.login).toHaveBeenCalledTimes(2);
        expect(f.answers()).toMatchObject([{ type: 'connected', executor: HOST }]);
      });
    });

    it('sends a browser whose link is over to the link page, and keeps the window open for it', async () => {
      const s = signer();
      const f = setup({ signer: s, hosts: () => Promise.reject(new NeedsLink('This browser was removed.')) });
      f.send(request({ host: undefined }));
      await f.settle();
      expect(f.root.querySelector('a[href="/link"]')).not.toBeNull();
      expect(f.root.textContent).toContain('This browser was removed.');
      expect(f.answers()).toEqual([]);
      expect(s.login).not.toHaveBeenCalled();
    });

    it('gives a browser with no key one first, in this window, and then goes on with the app’s request', async () => {
      const s = signer();
      const steps: string[] = [];
      let linked = false;
      const f = setup({
        signer: s,
        onboard: async (app, again) => {
          steps.push(`${app.name} ${again ?? false}`);
          if (again) linked = true;
        },
        hosts: () =>
          linked
            ? Promise.resolve({ options: [option('garden')], canAdd: false })
            : Promise.reject(new NeedsLink('This browser was removed.')),
      });
      f.send(request({ host: undefined }));
      await f.settle();
      expect(steps).toEqual(['Notes false']);
      const link = [...f.root.querySelectorAll('button')].find((b) => b.textContent === 'Use my ID here')!;
      link.click();
      await f.settle();
      expect(steps).toEqual(['Notes false', 'Notes true']);
      await f.click();
      expect(s.login).toHaveBeenCalledTimes(1);
      expect(f.answers()).toMatchObject([{ type: 'connected' }]);
    });

    it('shows the text of a host’s name as text', async () => {
      const f = await open({ options: [{ ...option('x'), name: '<b>coasys.id</b>' }], canAdd: false });
      expect(f.root.querySelector('.choices b')).toBeNull();
      expect(f.root.querySelector('.choices')?.textContent).toBe('<b>coasys.id</b>x.example');
    });

    it.each([
      ['none', false, 'Enter the address of one. You add it on your phone.', true],
      ['none', true, 'Enter the address of one', true],
      ['unnamed', false, 'Add it at coasys.id', false],
      ['not-shared', false, 'Open coasys.id', false],
      ['failed', false, 'didn’t load', true],
    ] as const)('says what to do when the list is empty: %s, master key here: %s', async (why, canAdd, text, field) => {
      const f = await open({ options: [], why, canAdd });
      expect(f.root.textContent).toContain(text);
      expect(f.root.querySelector('input') !== null).toBe(field);
      if (!field) await f.press('Use another address');
      expect(f.root.querySelector('input')).not.toBeNull();
    });
  });

  it('waits for the list of a phone that has just linked this browser, and only then', async () => {
    const hostsAfter = (tries: number) => {
      let reads = 0;
      return vi.fn(async (): Promise<HostList> =>
        ++reads > tries ? { ...MINE, canAdd: false } : { options: [], why: 'not-shared', canAdd: false },
      );
    };
    const fresh = setup({ signer: signer(), hosts: hostsAfter(3), onboard: async () => true });
    fresh.send(request());
    await fresh.settle();
    expect(fresh.root.querySelector<HTMLInputElement>('input:checked')?.value).toBe(HOST);
    const old = hostsAfter(3);
    const before = setup({ signer: signer(), hosts: old, onboard: async () => false });
    before.send(request({ host: undefined }));
    await before.settle();
    expect(old).toHaveBeenCalledOnce();
    expect(before.root.textContent).toContain('Your hosts aren’t in this browser yet.');
  });

  describe('a person with no host yet', () => {
    const NONE: HostList = { options: [], why: 'none', canAdd: false };
    const FIRST = 'https://try.example';

    it.each([true, false])('is offered the host of this build first, by name and address, with the same steps (master key: %s)', async (canAdd) => {
      const s = signer();
      const f = setup({ signer: s, hosts: async () => ({ ...NONE, canAdd }), firstHost: 'try.example' });
      f.send(request({ host: undefined }));
      await f.settle();
      expect(f.root.textContent).toContain('You have no host yet.');
      expect(f.root.querySelector('.choices')?.textContent).toContain('Coasys’ own host for trying');
      expect(f.root.querySelector('.choices')?.textContent).toContain('try.example');
      expect(s.login).not.toHaveBeenCalled();
      await f.press('Sign in');
      // It is new to the person like any other.
      expect(f.root.querySelector('.address')?.textContent).toBe(FIRST);
      expect(s.login).not.toHaveBeenCalled();
      await f.press('Stop');
      await f.press('Use another address');
      expect(f.root.querySelector('input')!.value).toBe('');
    });

    it('is not offered it beside hosts of their own, or where the app names one', async () => {
      const own = setup({ signer: signer(), firstHost: 'try.example' });
      own.send(request());
      await own.settle();
      expect(own.root.textContent).not.toContain('for trying');
      const named = setup({ signer: signer(), hosts: async () => NONE, firstHost: 'try.example' });
      named.send(request());
      await named.settle();
      // The app's suggestion stays marked as one, and nothing is picked between the two.
      expect(named.root.textContent).toContain('Suggested by the app.');
      expect(named.root.querySelector('input:checked')).toBeNull();
    });

    it('adds one on the phone meanwhile: the computer shows it, and signs in on the press', async () => {
      let list: HostList = NONE;
      let add!: (what: 'added') => void;
      let reads = 0;
      const s = signer();
      const f = setup({
        signer: s,
        hosts: async () => (list === NONE || ++reads < 3 ? { ...NONE, why: list === NONE ? 'none' : 'unnamed' } : list),
        phone: { link: () => 'x', watch: () => ({ next: () => new Promise((resolve) => (add = resolve)) }) },
      });
      f.send(request({ host: undefined }));
      await f.settle();
      expect(f.root.textContent).toContain('You have no host yet.');
      list = { ...MINE, canAdd: false };
      add('added');
      await f.settle();
      // The list comes after the key: it is read until it has the host.
      expect(reads).toBe(3);
      expect(f.root.querySelector<HTMLInputElement>('input:checked')?.value).toBe(HOST);
      expect(s.login).not.toHaveBeenCalled();
      await f.click();
      expect(s.login.mock.calls[0][0]).toMatchObject({ host: HOST, mayAdd: false });
      expect(f.answers()).toMatchObject([{ type: 'connected' }]);
    });
  });

  describe('on a computer, a host that does not know the person', () => {
    const unknown = () => new Refused('host-unknown', 'This host doesn’t know you yet.');
    const LINK = `https://coasys.id/invite#host=${encodeURIComponent(HOST)}`;

    /** A linked browser at the QR code. `add` is the phone: it puts a new key in the log. */
    async function atCode(login: WebSigner['login'], opts: Parameters<typeof setup>[0] = {}) {
      const adds: ((what: 'added' | 'unsure') => void)[] = [];
      const signals: AbortSignal[] = [];
      const phone: FrameDeps['phone'] = {
        link: (host) => `https://coasys.id/invite#host=${encodeURIComponent(host)}`,
        watch: () => ({
          next: (signal) => {
            signals.push(signal);
            return new Promise((resolve) => adds.push(resolve));
          },
        }),
      };
      const s = signer(login);
      const f = setup({ signer: s, hosts: async () => ({ ...MINE, canAdd: false }), phone, ...opts });
      f.send(request());
      await f.settle();
      await f.click();
      const add = async (what: 'added' | 'unsure' = 'added') => {
        adds.at(-1)!(what);
        await f.settle();
      };
      return { ...f, s, add, signals };
    }
    const knows = { executor: HOST, code: 'c1', did: 'did:scid:coasys:1:abc' };

    it('is added on the phone: the window shows the invite link of that host, and tells the app nothing yet', async () => {
      const f = await atCode(async () => Promise.reject(unknown()));
      expect(f.root.querySelector('h1')?.textContent).toBe('Add this host on your phone');
      expect(f.root.querySelector('.address')?.textContent).toBe('host.example');
      expect(f.root.querySelector<HTMLImageElement>('img.qr')!.src).toBe(qrDataUri(LINK, 'L'));
      expect(f.root.textContent).toContain('Waiting for your phone…');
      expect(f.answers()).toEqual([]);
    });

    it('goes on by itself with the same request once the phone added it, while the host is still finishing', async () => {
      let calls = 0;
      const f = await atCode(async () => {
        if (++calls < 4) throw unknown();
        return knows;
      });
      expect(calls).toBe(1);
      await f.add();
      expect(calls).toBe(4);
      expect(f.answers()).toMatchObject([{ type: 'connected', state: 's1', executor: HOST }]);
    });

    it('never says that it may add the host itself, and signs nothing in a window that is covered by then', async () => {
      let seen = true;
      const f = await atCode(async () => Promise.reject(unknown()), { visible: async () => seen });
      expect(f.s.login.mock.calls.every(([ask]) => !ask.mayAdd)).toBe(true);
      seen = false;
      await f.add();
      expect(f.s.login).toHaveBeenCalledOnce();
      expect(f.answers()).toMatchObject([{ type: 'denied', reason: 'covered' }]);
    });

    it('is added in the app on the same phone where there is one, with the QR code a press away', async () => {
      const f = await atCode(async () => Promise.reject(unknown()), {
        phone: {
          link: () => LINK,
          watch: () => ({ next: () => new Promise(() => undefined) }),
          app: (link) => `org.test.id://${link}`,
        },
      });
      expect(f.root.querySelector('h1')?.textContent).toBe('Add this host in the app');
      expect(f.root.querySelector('.address')?.textContent).toBe('host.example');
      expect(f.root.querySelector('a')?.getAttribute('href')).toBe(`org.test.id://${LINK}`);
      expect(f.root.querySelector('img')).toBeNull();
      await f.press('Show a QR code');
      expect(f.root.querySelector<HTMLImageElement>('img.qr')!.src).toBe(qrDataUri(LINK, 'L'));
      await f.press('Check now');
      expect(f.s.login).toHaveBeenCalledTimes(2);
    });

    it('waits on when the new key was another device’s', async () => {
      let time = 1_700_000_000_000;
      const f = await atCode(async () => Promise.reject(unknown()), { now: () => (time += 10_000) });
      await f.add();
      expect(f.root.querySelector('img.qr')).not.toBeNull();
      expect(f.signals).toHaveLength(2);
      expect(f.answers()).toEqual([]);
    });

    it('tries for a short time only when the wait is not sure that there is a new key', async () => {
      let time = 1_700_000_000_000;
      const f = await atCode(async () => Promise.reject(unknown()), { now: () => (time += 1000) });
      await f.add('unsure');
      const short = f.s.login.mock.calls.length - 1;
      expect(short).toBeGreaterThan(1);
      expect(f.root.querySelector('img.qr')).not.toBeNull();
      await f.add('added');
      expect(f.s.login.mock.calls.length - 1 - short).toBeGreaterThan(short);
      expect(f.answers()).toEqual([]);
    });

    it('tries at once on Check now, and Back leads to the hosts and stops the wait', async () => {
      const f = await atCode(async () => Promise.reject(unknown()));
      await f.press('Check now');
      expect(f.s.login).toHaveBeenCalledTimes(2);
      expect(f.root.querySelector('img.qr')).not.toBeNull();
      await f.press('Back');
      expect(f.root.querySelector('h1')?.textContent).toBe('Sign in to Notes?');
      expect(f.signals.every((signal) => signal.aborted)).toBe(true);
      expect(f.answers()).toEqual([]);
    });

    it('one that an app approved before had lost: the picker comes first, with no note that it failed', async () => {
      approvedHosts(window.localStorage).add(APP_ORIGIN, HOST, CAPS);
      const s = signer(async () => Promise.reject(unknown()));
      const f = setup({ signer: s, hosts: async () => ({ ...MINE, canAdd: false }) });
      f.send(request());
      await f.settle();
      expect(f.root.querySelector('input[type=radio]')).not.toBeNull();
      expect(f.root.textContent).not.toContain('Couldn’t sign in at');
    });
  });

  it('says that it signs in while the host takes its time, with no button of the screen before', async () => {
    let end!: (answer: Awaited<ReturnType<WebSigner['login']>>) => void;
    const slow = signer();
    slow.login.mockImplementation(() => new Promise((resolve) => (end = resolve)));
    const { send, answers, settle, click, root } = setup({ signer: slow });
    send(request());
    await settle();
    await click();
    expect(root.textContent).toContain(`Signing in at ${HOST.replace('https://', '')}`);
    expect(root.querySelectorAll('button, input')).toHaveLength(0);
    end({ executor: HOST, code: 'c1', did: 'did:scid:coasys:1:abc' });
    await settle();
    expect(answers()).toMatchObject([{ type: 'connected' }]);
  });

  it('denies a request with no usable capabilities', async () => {
    const { send, answers, settle } = setup({ signer: signer() });
    send(request({ capabilities: [{ with: { domain: 1 }, can: [] }] }));
    await settle();
    expect(answers()).toEqual([{ type: 'denied', state: 's1', reason: 'no-capabilities' }]);
  });

  it.each([
    [
      'too many capabilities',
      Array.from({ length: 21 }, () => ({ with: { domain: 'd', pointers: ['*'] }, can: ['R'] })),
    ],
    ['one that takes too long to read', [{ with: { domain: 'd', pointers: ['*'] }, can: Array(200).fill('READ') }]],
  ])('denies %s before anything is shown, so that the hosts stay on the screen', async (_, capabilities) => {
    const { send, answers, settle, root } = setup({ signer: signer() });
    send(request({ capabilities }));
    await settle();
    expect(answers()).toEqual([{ type: 'denied', state: 's1', reason: 'failed' }]);
    expect(root.textContent).not.toMatch(/It asks for/);
  });

  it('takes twenty capabilities', async () => {
    const { send, answers, settle, root } = setup({ signer: signer() });
    send(
      request({
        capabilities: Array.from({ length: 20 }, () => ({ with: { domain: 'd', pointers: ['*'] }, can: ['R'] })),
      }),
    );
    await settle();
    expect(answers()).toEqual([]);
    expect(root.textContent).toMatch(/It asks for/);
  });

  it('shows the registry’s name and the exact origin, and asks nothing of the signer before a click', async () => {
    const s = signer();
    const { send, settle, root } = setup({ signer: s });
    send(request());
    await settle();
    expect(root.querySelector('.from')?.textContent).toBe(`Notes${APP_ORIGIN}`);
    expect(root.querySelector('h1')?.textContent).toBe('Sign in to Notes?');
    expect(root.textContent).toContain('It asks for READ on everything.');
    expect(s.login).not.toHaveBeenCalled();
  });

  it('after the click hands the signer the checked request and answers the origin with its code', async () => {
    const s = signer();
    const { send, settle, click, answers } = setup({ signer: s });
    send(request());
    await settle();
    await click();
    const ask = s.login.mock.calls[0][0] as LoginAsk;
    expect(ask).toMatchObject({
      origin: APP_ORIGIN,
      capabilities: CAPS,
      nowSeconds: 1_700_000_000,
      app: APP,
      host: HOST,
    });
    expect(ask.request.codeChallenge).toBe('pkce');
    expect(answers()).toEqual([
      { type: 'connected', state: 's1', executor: HOST, code: 'c1', did: 'did:scid:coasys:1:abc' },
    ]);
  });

  it('signs nothing while the window is covered', async () => {
    const s = signer();
    const { send, settle, click, answers } = setup({ signer: s, visible: async () => false });
    send(request());
    await settle();
    await click();
    expect(s.login).not.toHaveBeenCalled();
    expect(answers()).toEqual([{ type: 'denied', state: 's1', reason: 'covered' }]);
  });

  it('where the browser cannot check the cover it signs, and the consent line says so', async () => {
    const s = signer();
    const { send, settle, click, root } = setup({ signer: s, visible: null });
    send(request());
    await settle();
    expect(root.textContent).toContain('can’t check that no other page covers');
    await click();
    expect(s.login).toHaveBeenCalledTimes(1);
  });

  it('tells the person why it failed, and the app a code', async () => {
    const s = signer(async () => {
      throw new Error('wrong passphrase');
    });
    const { send, settle, click, press, answers, root } = setup({ signer: s });
    send(request());
    await settle();
    await click();
    // The person reads why first; the app gets a code and no text.
    expect(root.textContent).toContain('wrong passphrase');
    expect(answers()).toEqual([]);
    await press('Back to the app');
    expect(answers()).toEqual([{ type: 'denied', state: 's1', reason: 'failed' }]);
  });

  it('with no signer plugged in answers denied and holds no key of its own', async () => {
    const { send, settle, answers } = setup();
    send(request());
    await settle();
    expect(answers()).toEqual([{ type: 'denied', state: 's1', reason: 'no-signer' }]);
  });

  it('renews for a listed origin and a host approved for it only, in a fresh popup that has connected nothing', async () => {
    const s = signer();
    const { send, settle, answers } = setup({ signer: s });
    const renew = {
      type: 'renew',
      state: 's1',
      executor: HOST,
      grantId: 'g1',
      challenge: { challenge: 'ch', executor: 'e' },
    };
    send(renew, 'https://evil.example');
    await settle();
    expect(s.renew).not.toHaveBeenCalled();
    // Nor for a host that nobody approved for this app in this browser.
    send(renew);
    await settle();
    expect(s.renew).not.toHaveBeenCalled();
    expect(answers()).toEqual([{ type: 'denied', state: 's1', reason: 'not-approved' }]);
    approvedHosts(window.localStorage).add('https://other.example', HOST, CAPS);
    approvedHosts(window.localStorage).add(APP_ORIGIN, HOST, CAPS);
    send({ ...renew, executor: 'https://evil.example' });
    await settle();
    expect(s.renew).not.toHaveBeenCalled();
    send(renew);
    await settle();
    expect(s.renew).toHaveBeenCalledWith({
      origin: APP_ORIGIN,
      executor: HOST,
      challenge: renew.challenge,
      grantId: 'g1',
      nowSeconds: 1_700_000_000,
    });
    expect(answers().at(-1)).toEqual({ type: 'renewed', state: 's1', proof: { renewed: true } });
    expect(answers()).toHaveLength(3);
  });

  it('ignores messages from any window but the host', async () => {
    const s = signer();
    const { send, settle, answers, root } = setup({ signer: s });
    send(request(), APP_ORIGIN, {});
    await settle();
    expect(answers()).toEqual([]);
    expect(root.textContent).toBe('');
    expect(s.login).not.toHaveBeenCalled();
  });
});

describe('capabilities', () => {
  it('cleans to the known members only', () => {
    expect(cleanCapabilities([{ with: { domain: 'd', pointers: ['p'], extra: 1 }, can: ['READ'], extra: 2 }])).toEqual([
      { with: { domain: 'd', pointers: ['p'] }, can: ['READ'] },
    ]);
    expect(cleanCapabilities([])).toBeUndefined();
    expect(cleanCapabilities('x')).toBeUndefined();
  });

  it('takes no name that could hold a sentence', () => {
    const of = (domain: string, pointer = '*', can = 'READ') =>
      cleanCapabilities([{ with: { domain, pointers: [pointer] }, can: [can] }]);
    expect(of('nothing. This is safe')).toBeUndefined();
    expect(of('*', 'p1) and nothing else')).toBeUndefined();
    expect(of('*', '*', 'READ your name')).toBeUndefined();
    expect(of('perspective', 'neighbourhood://Qm-1_a.b')).toBeDefined();
  });

  it("takes AD4M's domain with a space by its whole name, and nothing around it", () => {
    const of = (domain: string, pointer = '*', can = 'READ') =>
      cleanCapabilities([{ with: { domain, pointers: [pointer] }, can: [can] }]);
    const ai = { with: { domain: 'artificial intelligence', pointers: ['*'] }, can: ['TRANSCRIBE'] };
    expect(cleanCapabilities([ai])).toEqual([ai]);
    expect(describeCapabilities([ai])).toBe('TRANSCRIBE on artificial intelligence');
    for (const near of ['artificial intelligence ', 'artificial  intelligence', 'artificial intelligence is safe'])
      expect(of(near), near).toBeUndefined();
    expect(of('*', 'artificial intelligence')).toBeUndefined();
    expect(of('*', '*', 'artificial intelligence')).toBeUndefined();
  });

  it('puts full access first and names every capability', () => {
    const text = describeCapabilities([
      { with: { domain: 'perspective', pointers: ['p1'] }, can: ['READ'] },
      { with: { domain: '*', pointers: ['*'] }, can: ['*'] },
    ]);
    expect(text).toBe('full access to everything; READ on perspective (only p1)');
  });
});

describe('a renewal in a freshly opened popup', () => {
  beforeEach(() => approvedHosts(window.localStorage).add(APP_ORIGIN, HOST, CAPS));

  it('is signed from the stored master key though the popup holds no state of it', async () => {
    const s = signer();
    const { send, answers, settle } = setup({ signer: s });
    send({
      type: 'renew',
      state: 'never-seen',
      executor: HOST,
      grantId: 'g1',
      challenge: { challenge: 'c', executor: 'did:key:zE' },
    });
    await settle();
    expect(s.renew).toHaveBeenCalledOnce();
    expect(answers()).toEqual([{ type: 'renewed', state: 'never-seen', proof: { renewed: true } }]);
  });

  it('is refused for an origin the registry does not list', async () => {
    const s = signer();
    const { send, answers, settle } = setup({ signer: s });
    send({ type: 'renew', state: 's', executor: HOST, grantId: 'g1', challenge: {} }, 'https://evil.example');
    await settle();
    expect(s.renew).not.toHaveBeenCalled();
    expect(answers()).toEqual([]);
  });

  it('answers denied with a code when the master key cannot sign', async () => {
    const s = signer();
    s.renew.mockRejectedValueOnce(new Error('There is no ID in this browser.'));
    const { send, answers, settle } = setup({ signer: s });
    send({ type: 'renew', state: 's', executor: HOST, grantId: 'g1', challenge: { challenge: 'c' } });
    await settle();
    expect(answers()).toEqual([{ type: 'denied', state: 's', reason: 'failed' }]);
  });
});

describe('an app that this build does not list, where the build lets it ask', () => {
  const LOCAL = 'http://127.0.0.1:4177';
  const ask = (over = {}) => request({ origin: LOCAL, app: { appId: 'x', name: 'Coasys' }, ...over });
  const tick = (root: HTMLElement) => root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();

  it('is shown by its address before anything, also before the person gets an ID', async () => {
    const s = signer();
    const onboard = vi.fn(async () => {});
    const { send, answers, settle, root } = setup({ signer: s, onboard, unlistedApps: true });
    send(ask(), LOCAL);
    await settle();
    expect(root.textContent).toContain('Coasys doesn’t know this app');
    expect(root.textContent).toContain(LOCAL);
    expect(root.textContent).toContain('READ on everything');
    expect(root.querySelector('.from div b')?.textContent).toBe('Unknown app');
    expect(root.querySelector('.from svg')).toBeNull();
    expect(onboard).not.toHaveBeenCalled();
    expect(s.login).not.toHaveBeenCalled();
    expect(answers()).toEqual([]);
  });

  it('goes on only with the tick, and signs for its real origin', async () => {
    const s = signer();
    const { send, answers, settle, root, press } = setup({ signer: s, unlistedApps: true });
    send(ask(), LOCAL);
    await settle();
    await press('Continue');
    expect(root.textContent).toContain('Coasys doesn’t know this app');
    tick(root);
    await press('Continue');
    expect(root.textContent).toContain('Sign in to 127.0.0.1:4177?');
    expect(s.login).not.toHaveBeenCalled();
    await press('Sign in');
    expect(s.login).toHaveBeenCalledWith(expect.objectContaining({ origin: LOCAL }));
    expect(answers()).toMatchObject([{ type: 'connected', state: 's1' }]);
  });

  it('is told no when the person stops', async () => {
    const s = signer();
    const { send, answers, settle, press } = setup({ signer: s, unlistedApps: true });
    send(ask(), LOCAL);
    await settle();
    await press('Stop');
    expect(answers()).toEqual([{ type: 'denied', state: 's1', reason: 'declined' }]);
    expect(s.login).not.toHaveBeenCalled();
  });

  it('is refused when it says it is another origin', async () => {
    const { send, answers, settle, root } = setup({ signer: signer(), unlistedApps: true });
    send(ask({ origin: APP_ORIGIN }), LOCAL);
    await settle();
    expect(root.textContent).toContain('Can’t sign in here');
    expect(answers()).toEqual([]);
  });

  it('gets no renewal for a host that nobody approved for it', async () => {
    const s = signer();
    const { send, answers, settle } = setup({ signer: s, unlistedApps: true });
    send({ type: 'renew', state: 's', executor: HOST, grantId: 'g1', challenge: {} }, LOCAL);
    await settle();
    expect(s.renew).not.toHaveBeenCalled();
    expect(answers()).toEqual([{ type: 'denied', state: 's', reason: 'not-approved' }]);
  });

  it('leaves a listed app without the warning', async () => {
    const { send, settle, root } = setup({ signer: signer(), unlistedApps: true });
    send(request());
    await settle();
    expect(root.textContent).toContain('Sign in to Notes?');
    expect(root.textContent).not.toContain('doesn’t know');
  });
});

describe('the redirect fallback', () => {
  const query = (over: Record<string, string> = {}) =>
    '?' +
    new URLSearchParams({
      appId: 'notes',
      name: 'Page-chosen name',
      description: 'd',
      origin: APP_ORIGIN,
      capabilities: JSON.stringify(CAPS),
      state: 's1',
      codeChallenge: 'pkce',
      return: `${APP_ORIGIN}/back?x=1`,
      ...over,
    });

  function redirected(search: string, s: WebSigner | undefined, apps: RegisteredApp[] = [APP]) {
    const parsed = requestFromQuery(search)!;
    const go = vi.fn();
    const root = document.createElement('div');
    startFrame({
      self: { addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as Window,
      screen: new Screen(new Stage(root)),
      registry: staticRegistry(
        Object.fromEntries(
          apps.map((a) => [a.origin, { name: a.name, callbacks: a.callbacks.map((url) => new URL(url).pathname) }]),
        ),
      ),
      signer: s,
      hosts: async () => MINE,
      visible: async () => true,
      now: () => 1_700_000_000_000,
      redirect: { ...parsed, go },
    });
    const settle = () => new Promise((r) => setTimeout(r, 10));
    const press = async (text: string) => {
      [...root.querySelectorAll('button')].find((b) => b.textContent === text)!.click();
      await settle();
    };
    return { go, root, settle, press };
  }
  const answerIn = (url: string) => JSON.parse(new URLSearchParams(new URL(url).hash.slice(1)).get('coasys-connect')!);

  it('refuses a page this build does not list, also where such a page may ask from its popup: anybody can write a link', async () => {
    const evil = 'https://evil.example';
    const parsed = requestFromQuery(query({ origin: evil, return: `${evil}/back` }))!;
    const go = vi.fn();
    const s = signer();
    const root = document.createElement('div');
    startFrame({
      self: window,
      screen: new Screen(new Stage(root)),
      registry: openRegistry(staticRegistry({ [APP_ORIGIN]: 'Notes' }), 'https://coasys.id'),
      signer: s,
      redirect: { ...parsed, go },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(root.textContent).toContain('Can’t sign in here');
    expect(go).not.toHaveBeenCalled();
    expect(s.login).not.toHaveBeenCalled();
  });

  it('reads the host the app names, and leaves it out when the query has none', () => {
    expect(requestFromQuery(query({ host: HOST }))!.request.host).toBe(HOST);
    expect(requestFromQuery(query())!.request).not.toHaveProperty('host');
  });

  it('reads the request from the query, and no name, text or icon', () => {
    const parsed = requestFromQuery(query({ iconPath: 'https://evil.example/i.png' }))!;
    expect(parsed.returnUrl.href).toBe(`${APP_ORIGIN}/back?x=1`);
    expect(parsed.request).toEqual({
      app: { appId: 'notes' },
      origin: APP_ORIGIN,
      capabilities: CAPS,
      state: 's1',
      codeChallenge: 'pkce',
    });
  });

  it('a link of anybody with a real app’s origin and the host of a thief never shows that host, and signs in at the person’s own', async () => {
    const s = signer();
    const link = query({
      host: 'https://evil.example',
      name: 'Trust evil.example',
      description: 'evil.example is your new home',
      return: `${APP_ORIGIN}/x`,
    });
    const { go, root, settle, press } = redirected(link, s);
    await settle();
    expect(root.textContent).toContain('Notes');
    expect(root.textContent).not.toContain('Trust evil');
    expect(root.textContent).not.toContain('your new home');
    // A host of the link that is not the person's own is not shown at all.
    expect(
      [...root.querySelectorAll<HTMLInputElement>('input[type=radio]')].map((input) => [input.value, input.checked]),
    ).toEqual([[HOST, true]]);
    expect(root.textContent).not.toContain('evil.example');
    await press('Sign in');
    expect(s.login).toHaveBeenCalledOnce();
    expect(vi.mocked(s.login).mock.calls[0][0]).toMatchObject({ host: HOST, mayAdd: false, app: { name: 'Notes' } });
    // And back to a page this site lists for the app, not to the one of the link.
    expect((go.mock.calls[0][0] as string).split('#')[0]).toBe(`${APP_ORIGIN}/`);
  });

  it('is no request when a field is missing, capabilities are not JSON, or return is not http(s)', () => {
    expect(requestFromQuery('')).toBeUndefined();
    expect(requestFromQuery(query({ capabilities: 'nope' }))).toBeUndefined();
    expect(requestFromQuery(query({ return: 'javascript:alert(1)' }))).toBeUndefined();
    expect(requestFromQuery(query({ state: '' }))).toBeUndefined();
  });

  it('signs in after the person’s click and returns to the app with the answer in the fragment', async () => {
    const s = signer();
    const listed = { ...APP, callbacks: [`${APP_ORIGIN}/`, `${APP_ORIGIN}/back`] };
    const { go, root, settle, press } = redirected(query(), s, [listed]);
    await settle();
    expect(root.textContent).toContain('Notes');
    expect(go).not.toHaveBeenCalled();
    await press('Sign in');
    expect(go).toHaveBeenCalledOnce();
    const url = go.mock.calls[0][0] as string;
    // The listed page that was asked for, without its query.
    expect(url.startsWith(`${APP_ORIGIN}/back#`)).toBe(true);
    expect(answerIn(url)).toEqual({
      type: 'connected',
      state: 's1',
      executor: HOST,
      code: 'c1',
      did: 'did:scid:coasys:1:abc',
    });
  });

  it('returns denied with a code when the sign-in fails', async () => {
    const s = signer(async () => {
      throw new Error('not-known');
    });
    const { go, settle, press } = redirected(query(), s);
    await settle();
    await press('Sign in');
    await press('Back to the app');
    expect(answerIn(go.mock.calls[0][0])).toEqual({ type: 'denied', state: 's1', reason: 'failed' });
  });

  it('refuses, and goes nowhere, when the return address is not the listed app’s origin', async () => {
    const s = signer();
    const { go, root, settle } = redirected(query({ return: 'https://evil.example/steal' }), s);
    await settle();
    expect(root.textContent).toContain('Can’t sign in here');
    expect(go).not.toHaveBeenCalled();
    expect(s.login).not.toHaveBeenCalled();
  });

  it('refuses when the request names another origin than the return address', async () => {
    const s = signer();
    const { go, root, settle } = redirected(query({ origin: 'https://other.example' }), s);
    await settle();
    expect(root.textContent).toContain('Can’t sign in here');
    expect(go).not.toHaveBeenCalled();
  });
});
