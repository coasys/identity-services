import { describe, expect, it, vi } from 'vitest';

import { hostOn, linkStore, phoneWithIdentity } from '../../tests/linkStore.ts';
import { person } from '../../tests/page.ts';
import type { Holds } from '../holder.ts';
import { addHostedDevice, HostJoinError } from '../hostJoin.ts';
import { PhoneHosts } from '../hosts.ts';
import { inviteLink, readInvite } from '../inviteLink.ts';
import { Stage } from '../look/parts.ts';
import { JOIN_REFUSED } from '../session.ts';
import { Screen } from './connect.ts';
import { type InviteDeps, runInvite } from './invite.ts';

const HOST = 'https://garden.example';

describe('the invite link', () => {
  it('reads the host and the secret from the fragment, and nothing else', () => {
    expect(readInvite('#host=https%3A%2F%2Fgarden.example&secret=s3cret')).toEqual({ host: HOST, secret: 's3cret' });
    expect(readInvite('#host=garden.example:8443')).toEqual({ host: 'https://garden.example:8443' });
    expect(readInvite('#host=https://garden.example&secret=a%26b%3Dc')).toEqual({ host: HOST, secret: 'a&b=c' });
  });

  it('refuses a link with no usable host', () => {
    for (const fragment of ['', '#', '#secret=s3cret', '#host=', '#host=http://garden.example', '#host=ftp://x']) {
      expect(readInvite(fragment), fragment).toBeUndefined();
    }
    expect(readInvite(`#host=${HOST}&secret=${'x'.repeat(600)}`)).toBeUndefined();
  });

  it('writes the link back with the same host and secret', () => {
    const invite = { host: HOST, secret: 'a&b=c' };
    expect(readInvite(new URL(inviteLink('https://coasys.id/invite', invite)).hash)).toEqual(invite);
    expect(inviteLink('https://coasys.id/invite', { host: HOST })).toBe(
      'https://coasys.id/invite#host=https%3A%2F%2Fgarden.example',
    );
  });
});

describe('the invite page', () => {
  /** A page for a person who holds `holds`, with a host that answers as `info` says and takes the invites in `good`. */
  async function open(
    holds: Holds,
    over: Partial<InviteDeps> = {},
    host: { info?: Parameters<typeof hostOn>[1]; good?: string[] } = {},
  ) {
    const net = linkStore();
    const phone = await phoneWithIdentity(net);
    const garden = hostOn(net, host.info, host.good);
    const hosts = new PhoneHosts(phone.record, net.store, async () => phone.scid);
    const stage = new Stage(document.createElement('div'));
    const hostInfo = vi.fn(async () => garden.executor.hostInfo());
    const join = vi.fn(async (address: string, secret: string | undefined) => {
      await addHostedDevice({
        vault: phone.vault,
        store: net.store,
        host: garden.executor,
        scid: phone.scid,
        inviteSecret: secret,
        onAdded: (added) => hosts.added(address, added),
      });
    });
    const invite = { host: HOST, secret: 's3cret' };
    const deps: InviteDeps = {
      stage,
      invite,
      link: inviteLink('https://coasys.id/invite', invite),
      resume: async () => undefined,
      follow: async () => undefined,
      listed: async (address) => (await hosts.list({})).options.some((option) => option.url === address),
      holds: async () => holds,
      makesIds: true,
      hostInfo,
      join,
      back: 'https://coasys.app',
      ...over,
    };
    // The page waits for the person at the step for a new host: it is shown once the host has answered.
    void runInvite(deps);
    await vi.waitFor(() => {
      const title = stage.root.querySelector('h1')?.textContent;
      if (!title || title === 'One moment') throw new Error('not shown yet');
    });
    const page = person(stage.root);
    const tick = () => {
      stage.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked = true;
    };
    return { stage, root: stage.root, page, tick, hostInfo, join, garden, net, phone, hosts };
  }

  const links = (root: HTMLElement) => [...root.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);

  it('says so when the link names no host', async () => {
    const w = await open('phone', { invite: undefined });
    expect(w.page.text()).toContain('This link doesn’t work');
    expect(w.page.text()).toContain('Open the invite link again, or ask the host’s operator for a new one.');
    expect(w.hostInfo).not.toHaveBeenCalled();
  });

  it('leads to the app from the browser of a phone that holds no ID, and back to the browser after the join', async () => {
    const app = 'org.test.id://invite#host=x';
    const none = await open('nothing', { app, hasApp: true });
    expect(links(none.root)).toContainEqual(['Open the Coasys ID app', app]);
    expect(links((await open('nothing')).root).map(([text]) => text)).not.toContain('Open the Coasys ID app');
    const w = await open('phone', { here: true });
    await w.page.sees('Add a new host?');
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('Go back to your browser.');
  });

  it('keeps an invite with a secret from the app, and says what to do instead', async () => {
    const w = await open('nothing', { hasApp: true });
    expect(links(w.root).map(([text]) => text)).toEqual(['Create my ID', 'Restore my ID']);
    expect(w.page.text()).toContain('This invite is private.');
    expect(w.page.text()).toContain('scan the QR code');
    await w.page.press('Show QR code');
    expect(w.page.text()).toContain('Don’t show this code to anyone else.');
    expect(w.root.querySelector('img.qr')).not.toBeNull();
    expect(w.root.querySelector('a')).toBeNull();
  });

  it('leads a linked browser on a phone to the app, for the same step with the address, and keeps the QR code near', async () => {
    const app = 'org.test.id://invite#host=x';
    const w = await open('linked', { app, hasApp: true });
    expect(w.page.text()).toContain('garden.example');
    expect(links(w.root)).toEqual([['Open the Coasys ID app', app]]);
    expect(w.root.querySelector('img')).toBeNull();
    await w.page.press('Show QR code');
    expect(w.root.querySelector('img.qr')).not.toBeNull();
    expect(w.join).not.toHaveBeenCalled();
    expect(w.hostInfo).not.toHaveBeenCalled();
  });

  it('gives a linked browser on a phone no way to the app for an invite with a secret, and says why', async () => {
    const w = await open('linked', { hasApp: true });
    expect(links(w.root)).toEqual([]);
    expect(w.page.text()).toContain('This invite is private.');
    await w.page.press('Show QR code');
    expect(w.root.querySelector('img.qr')).not.toBeNull();
  });

  it('shows a computer the QR code at once, linked or not', async () => {
    for (const holds of ['linked', 'nothing'] as const) {
      const w = await open(holds, { makesIds: false });
      expect(w.root.querySelector('img.qr'), holds).not.toBeNull();
      expect(w.root.querySelector('button'), holds).toBeNull();
    }
  });

  it('finishes an open key change before it looks at what the browser holds', async () => {
    let finish: () => void = () => undefined;
    const order: string[] = [];
    const net = linkStore();
    const phone = await phoneWithIdentity(net);
    const garden = hostOn(net);
    const stage = new Stage(document.createElement('div'));
    const invite = { host: HOST, secret: 's3cret' };
    void runInvite({
      stage,
      invite,
      link: inviteLink('https://coasys.id/invite', invite),
      resume: () => new Promise<void>((resolve) => void (finish = () => (order.push('resumed'), resolve()))),
      follow: async () => void order.push('follow'),
      listed: async () => false,
      holds: async () => (order.push('holds'), 'phone'),
      makesIds: true,
      hostInfo: async () => (order.push('info'), garden.executor.hostInfo()),
      join: async () => undefined,
    });
    await new Promise((r) => setTimeout(r, 20));
    // The key that is here may be the old one: nothing reads it, signs or calls the host yet.
    expect(order).toEqual([]);
    expect(phone.scid).toBeTruthy();
    finish();
    await vi.waitFor(() => expect(order).toEqual(['resumed', 'follow', 'holds', 'info']));
  });

  it('says that the ID was removed when another tab removes it', async () => {
    let removed: () => void = () => undefined;
    const w = await open('phone', { follow: async (react) => void (removed = react) });
    await w.page.sees('Add a new host?');
    removed();
    expect(w.page.text()).toContain('This ID was removed');
    expect(w.root.querySelector('button')).toBeNull();
    expect(w.join).not.toHaveBeenCalled();
  });

  it('says that a host of the person’s list is one of their devices, and dials nothing', async () => {
    const w = await open('phone', { listed: async () => true });
    expect(w.page.text()).toContain('This host is already one of your devices.');
    expect(w.root.querySelector('.address')!.textContent).toBe('garden.example');
    expect(links(w.root)).toEqual([
      ['My ID', '/me'],
      ['Back to Coasys', 'https://coasys.app'],
    ]);
    expect(w.hostInfo).not.toHaveBeenCalled();
    expect(w.join).not.toHaveBeenCalled();
  });

  it('adds a host of the list again when it lost the person, with the step for a new host', async () => {
    const w = await open('phone', { listed: async () => true });
    expect(w.page.text()).toContain('Does it say that it doesn’t know you?');
    await w.page.press('Add it again');
    await w.page.sees('Add a new host?');
    expect(w.join).not.toHaveBeenCalled();
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('Host added');
    expect(w.garden.keys).toHaveLength(1);
  });

  it('offers a second try when a host not in the list still has an earlier entry for the person', async () => {
    const w = await open('phone', {
      join: async () => {
        throw new HostJoinError(JOIN_REFUSED.earlierEntry);
      },
    });
    await w.page.sees('Add a new host?');
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('This host still has an earlier entry for you. Try again in a few minutes.');
    expect(w.page.text()).toContain('Couldn’t add this host');
    expect(w.page.text()).not.toContain('This host is already one of your devices.');
    expect(w.page.text()).toContain('Try again');
  });

  it('lists the host after a join, so that the same link says it is a device already', async () => {
    const w = await open('phone', {}, { info: { signup: 'by_invite' }, good: ['s3cret'] });
    await w.page.sees('Add a new host?');
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('Host added');
    expect(await w.hosts.list({}).then((list) => list.options.some((option) => option.url === HOST))).toBe(true);
  });

  it('sends a phone with no ID to make one, and to open the link again after', async () => {
    const w = await open('nothing');
    expect(w.page.text()).toContain('Create your ID first');
    expect(w.page.text()).toContain('open the invite link again');
    expect(w.page.text()).toContain('Have an ID already? Open the link in the browser that holds it.');
    expect(links(w.root)).toEqual([
      ['Create my ID', '/create'],
      ['Restore my ID', '/restore'],
    ]);
    expect(w.hostInfo).not.toHaveBeenCalled();
    // The secret is nowhere on the page.
    expect(w.root.innerHTML).not.toContain('s3cret');
  });

  it.each([
    ['a computer with no ID', 'nothing', false],
    ['a linked browser', 'linked', true],
  ] as const)('shows the QR code with the whole link for %s, and joins nothing', async (_name, holds, makesIds) => {
    const w = await open(holds, { makesIds });
    expect(w.page.text()).toContain('Open this on your phone');
    expect(w.page.text()).toContain('Have an ID already? Open the link in the browser that holds it.');
    const image = w.root.querySelector<HTMLImageElement>('img.qr')!;
    expect(image.src).toMatch(/^data:image\//);
    expect(image.alt).toBe('QR code of the invite link');
    expect(w.root.innerHTML).not.toContain('s3cret');
    expect(w.root.querySelector('button')).toBeNull();
    expect(w.hostInfo).not.toHaveBeenCalled();
    expect(w.join).not.toHaveBeenCalled();
    expect(w.garden.secrets).toEqual([]);
  });

  it('a linked browser says that it can sign in and cannot add', async () => {
    const w = await open('linked');
    expect(w.page.text()).toContain('can sign in with your ID, but it can’t add a host');
  });

  it('adds the host only after the new-host step, with the secret, and keeps it in the list', async () => {
    const w = await open('phone', {}, { info: { signup: 'by_invite' }, good: ['s3cret'] });
    await w.page.sees('Add a new host?');
    // The whole address, and what it means: no name and no note of the link.
    expect(w.root.querySelector('.address')!.textContent).toBe('garden.example');
    expect(w.page.text()).toContain('It becomes one of your devices.');
    expect(w.join).not.toHaveBeenCalled();
    expect(w.garden.secrets).toEqual([]);

    // Without the tick, nothing happens.
    await w.page.press('Add this host');
    expect(w.join).not.toHaveBeenCalled();

    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('Host added');
    expect(w.garden.secrets).toEqual(['s3cret']);
    expect(w.garden.keys).toHaveLength(1);
    expect(links(w.root)).toEqual([
      ['My ID', '/me'],
      ['Back to Coasys', 'https://coasys.app'],
    ]);
    expect(w.page.text()).toContain('It is now one of your devices.');
    expect(w.page.text()).toContain('it continues there by itself');
    expect((await w.hosts.list({})).options.map((option) => option.url)).toEqual([HOST]);
  });

  it('adds nothing when the person stops', async () => {
    const w = await open('phone', {}, { info: { signup: 'by_invite' }, good: ['s3cret'] });
    await w.page.sees('Add a new host?');
    await w.page.press('Stop');
    await w.page.sees('Nothing was added');
    expect(w.join).not.toHaveBeenCalled();
    expect(w.garden.secrets).toEqual([]);
  });

  it('adds a host that takes anyone, from a link with no secret', async () => {
    const invite = { host: HOST };
    const w = await open('phone', { invite, link: inviteLink('https://coasys.id/invite', invite) });
    await w.page.sees('Add a new host?');
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('Host added');
    expect(w.garden.secrets).toEqual([undefined]);
  });

  it('says that a host which takes no one does not, before any step', async () => {
    const w = await open('phone', {}, { info: { signup: 'no_one' } });
    expect(w.page.text()).toContain(JOIN_REFUSED.closed);
    expect(w.page.text()).not.toContain('Add this host');
    expect(w.root.querySelector('button')).toBeNull();
    expect(w.garden.secrets).toEqual([]);
  });

  it('says that a host that takes people by invite needs one, when the link has no secret', async () => {
    const invite = { host: HOST };
    const w = await open('phone', { invite }, { info: { signup: 'by_invite' } });
    expect(w.page.text()).toContain(JOIN_REFUSED.needsInvite);
    expect(w.root.querySelector('button')).toBeNull();
    expect(w.garden.secrets).toEqual([]);
  });

  it('says that a host that is full is', async () => {
    const w = await open('phone', {}, { info: { full: true } });
    expect(w.page.text()).toContain('This host is full.');
  });

  it('says that an invite that is used, revoked or expired is, and offers no second try', async () => {
    const w = await open('phone', {}, { info: { signup: 'by_invite' }, good: ['another'] });
    await w.page.sees('Add a new host?');
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees(JOIN_REFUSED.badInvite);
    expect(w.garden.keys).toEqual([]);
    expect(w.root.querySelector('button')).toBeNull();
    // The offer that the host never took is taken back from the store.
    // (The person's own list, read before the step, spent the offer of the phone's setup.)
    expect([...w.net.offers.values()].map((offer) => offer.state)).toEqual(['spent', 'cancelled']);
  });

  it('offers another try when the host cannot be reached, with a step of its own again', async () => {
    let up = false;
    const w = await open('phone', {
      hostInfo: async () => {
        if (!up) throw new Error('offline');
        return { multiUser: true, signup: 'anyone', name: 'Garden', full: false, runByCoasys: false };
      },
    });
    expect(w.page.text()).toContain('Can’t reach this host');
    expect(w.root.querySelector('.address')!.textContent).toBe('garden.example');
    up = true;
    await w.page.press('Try again');
    await w.page.sees('Add a new host?');
    expect(w.join).not.toHaveBeenCalled();
  });

  it('shows what went wrong in words, never the host’s own text', async () => {
    const w = await open('phone', {
      join: async () => {
        throw new Error('rpc: panic at the disco');
      },
    });
    await w.page.sees('Add a new host?');
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('Couldn’t add this host');
    expect(w.page.text()).toContain('Something went wrong. Try again.');
    expect(w.page.text()).not.toContain('disco');
    await w.page.press('Try again');
    await w.page.sees('Add a new host?');
  });

  it('shows the reason of a join that the host did not finish', async () => {
    const w = await open('phone', {
      join: async () => {
        throw new HostJoinError('The host didn’t answer in time. Try again.');
      },
    });
    await w.page.sees('Add a new host?');
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('The host didn’t answer in time. Try again.');
  });

  it('shows no Back button when the build lists no Coasys app', async () => {
    const w = await open('phone', { back: undefined });
    await w.page.sees('Add a new host?');
    w.tick();
    await w.page.press('Add this host');
    await w.page.sees('Host added');
    expect(links(w.root)).toEqual([['My ID', '/me']]);
  });
});

describe('the step for a new host, in Connect', () => {
  it.each([
    ['by_invite', JOIN_REFUSED.needsInvite],
    ['no_one', JOIN_REFUSED.closed],
  ] as const)('says what a %s host needs and tries no join', async (signup, text) => {
    const stage = new Stage(document.createElement('div'));
    const answer = new Screen(stage).newHost('garden.example', true, signup);
    const page = person(stage.root);
    await page.sees(text);
    expect(stage.root.querySelector('input')).toBeNull();
    expect(page.text()).not.toContain('Add this host');
    await page.press('Back');
    expect(await answer).toBe(false);
  });

  it.each([
    ['10.0.0.5:8443', true],
    ['my-box.tail1234.ts.net', true],
    ['garden.example', false],
  ])('says whether %s works only on a private network, as information with the tick kept', async (address, line) => {
    const stage = new Stage(document.createElement('div'));
    void new Screen(stage).newHost(address, true, 'anyone');
    const page = person(stage.root);
    await page.sees('Add a new host?');
    expect(page.text().includes('This address works only on a private network.')).toBe(line);
    expect(stage.root.querySelector('input[type=checkbox]')).not.toBeNull();
    expect(page.text()).toContain('Add this host');
  });

  it('keeps the tick for a host that takes anyone', async () => {
    const stage = new Stage(document.createElement('div'));
    const answer = new Screen(stage).newHost('garden.example', true, 'anyone');
    const page = person(stage.root);
    await page.sees('It becomes one of your devices.');
    stage.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked = true;
    await page.press('Add this host');
    expect(await answer).toBe(true);
  });
});
