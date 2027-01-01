import { KelChain } from '@coasys/identity-wasm';
import { expect, it, onTestFinished, vi } from 'vitest';

import { botOn, linkStore, mePage, phoneWithIdentity } from '../tests/linkStore.ts';
import { person } from '../tests/page.ts';
import { openBotLink } from './botLink.ts';
import { PhoneHosts } from './hosts.ts';
import { Stage } from './look/parts.ts';
import { runMePage } from './screens/me.ts';
import type { HostInfo } from './session.ts';

/** A phone on `/me`, over a store in memory, with a bot elsewhere. `links` is what the person passed on. */
async function world() {
  const net = linkStore();
  onTestFinished(net.close);
  const phone = await phoneWithIdentity(net);
  const clock = { offset: 0 };
  const links: string[] = [];
  const root = document.createElement('div');
  await runMePage({
    ...mePage(net, phone, new Stage(root)),
    bots: {
      now: () => Date.now() + clock.offset,
      sleep: () => new Promise((r) => setTimeout(r, 2)),
      copy: async (link) => (links.push(link), true),
      share: async (link) => void links.push(link),
    },
  });
  const page = person(root);
  const toLink = async () => {
    await page.press('Add a bot');
    await page.sees('It writes in its own name, marked as your bot.');
    await page.press('Make a link');
    await page.sees('Give this link to your bot');
    await page.press('Copy link');
    await page.sees('Copied');
    return links.at(-1)!;
  };
  const toCode = async (bot = botOn(net)) => {
    const code = await bot.claim(await toLink());
    await page.sees('Is this your bot’s code?');
    return { bot, code };
  };
  const state = () => {
    const chain = KelChain.fold(net.logs.get(phone.scid)!);
    const { keys } = chain.state() as {
      keys: Record<string, { sign: string; bot: boolean; signIn: boolean; revoked: number | null }>;
    };
    chain.free();
    return Object.values(keys);
  };
  const bots = () => state().filter((key) => key.bot && key.revoked == null);
  const offer = () => [...net.offers.values()].at(-1)!;
  return { net, phone, clock, links, root, page, toLink, toCode, state, bots, offer };
}

it('adds a bot after the person compared the code, lists it with its mark, and removes it', async () => {
  const w = await world();
  const { bot, code } = await w.toCode();
  expect(w.root.querySelector('.match')!.textContent).toBe(code);
  // The link is used up: it is on no screen any more, and nothing is added before the yes.
  expect(w.root.innerHTML).not.toContain('coasys:offer');
  expect(w.bots()).toEqual([]);
  (w.root.querySelector('input') as HTMLInputElement).value = 'Data';
  await w.page.press('Add');
  await w.page.sees('Bot added');
  expect(w.bots().map((key) => key.sign)).toEqual([bot.key()]);

  await w.page.press('My ID');
  await w.page.sees('You added Data');
  const line = [...w.root.querySelectorAll('.item')].find((item) => item.textContent.includes('Data'))!;
  expect(line.textContent).toContain('Your bot');
  // Green is for what counts as the person.
  expect(line.classList.contains('counts-as-you')).toBe(false);
  await w.page.open('Data');
  await w.page.sees('It loses its key and starts over as somebody new.');
  await w.page.press('Remove it');
  await w.page.sees('Data was removed.');
  expect(w.bots()).toEqual([]);
});

it('never makes a device of what claims the link, whatever the other side says', async () => {
  const w = await world();
  const link = await w.toLink();
  // The pinned identity-wasm makes the offer string of the version that the apps read.
  expect(new URL(link).hash.startsWith('#coasys:offer:2:')).toBe(true);
  expect(w.offer().signed).toMatchObject({ offer: { kind: 'bot' } });
  const thief = botOn(w.net);
  await thief.claim(link, { canKeepMaster: true, hint: 'My computer' });
  // The store lies about the offer too: the page spends the one it made.
  (w.offer().signed.offer as unknown as { kind: string }).kind = 'device';
  await w.page.press('Add');
  await w.page.sees('Bot added');
  expect(w.state().find((key) => key.sign === thief.key())).toMatchObject({ bot: true, signIn: false });
  // Nothing goes to its inbox: it asked for the master key.
  expect(w.net.calls.filter((call) => call.startsWith('PUT') && call.includes('inbox'))).toEqual([]);
});

it('takes no answer that names a kind of its own', async () => {
  const w = await world();
  await botOn(w.net).claim(await w.toLink(), { extra: { kind: 'device' } });
  await w.page.sees('The answer to this link isn’t right.');
  await vi.waitFor(() => expect(w.offer().state).toBe('cancelled'));
  expect(w.state().filter((key) => !key.signIn)).toEqual([]);
});

it('adds nothing when the codes differ and the person cancels', async () => {
  const w = await world();
  await w.toCode();
  await w.page.press('Cancel');
  await w.page.sees('Nothing was added.');
  await vi.waitFor(() => expect(w.offer().state).toBe('cancelled'));
  expect(w.bots()).toEqual([]);
});

it('takes no second claim, and none after a cancel', async () => {
  const w = await world();
  const { code } = await w.toCode();
  await expect(botOn(w.net).claim(w.links[0])).rejects.toThrow('claimed');
  expect(w.root.querySelector('.match')!.textContent).toBe(code);
  await w.page.press('Cancel');
  await w.page.sees('Nothing was added.');
  await w.page.press('Make a new link');
  await w.page.sees('Give this link to your bot');
  await w.page.press('Cancel');
  await w.page.sees('Nothing was added.');
  await vi.waitFor(() => expect(w.offer().state).toBe('cancelled'));
  await w.page.press('Back');
  await w.page.sees('Your devices');
});

it('ends when the link has expired, and when the yes comes too late', async () => {
  const w = await world();
  await w.toLink();
  w.clock.offset = 301_000;
  await w.page.sees('The link has expired.');
  await vi.waitFor(() => expect(w.offer().state).toBe('cancelled'));

  w.clock.offset = 0;
  await w.page.press('Make a new link');
  await w.page.press('Share link');
  await vi.waitFor(() => expect(w.links).toHaveLength(2));
  await botOn(w.net).claim(w.links[1]);
  await w.page.sees('Is this your bot’s code?');
  w.net.refuse('/events', 403, 'claim');
  await w.page.press('Add');
  await w.page.sees('That took too long.');
  expect(w.bots()).toEqual([]);
});

it('takes an answer that came in time while the phone was asleep', async () => {
  const w = await world();
  const link = await w.toLink();
  w.net.offline(true);
  await w.page.sees('No connection.');
  const answered = botOn(w.net).claim(link);
  await answered;
  w.net.offline(false);
  w.clock.offset = 310_000;
  await w.page.sees('Is this your bot’s code?');
});

it('says so while there is no connection, and goes on by itself', async () => {
  const w = await world();
  const link = await w.toLink();
  w.net.offline(true);
  await w.page.sees('No connection.');
  w.net.offline(false);
  await w.page.sees('Waiting for your bot');
  await botOn(w.net).claim(link);
  await w.page.sees('Is this your bot’s code?');
});

it('offers another try when the link could not be made', async () => {
  const w = await world();
  await w.page.press('Add a bot');
  w.net.offline(true);
  await w.page.press('Make a link');
  await w.page.sees('Couldn’t make a link');
  w.net.offline(false);
  await w.page.press('Try again');
  await w.page.sees('Give this link to your bot');
});

it('adds the bot once when the answer to the yes was lost, and never says that nothing was added', async () => {
  const w = await world();
  const { bot } = await w.toCode();
  w.net.loseAnswer('/events');
  await w.page.press('Add');
  await w.page.sees('Couldn’t add the bot');
  expect(w.bots()).toHaveLength(1);
  await w.page.press('Cancel');
  await w.page.sees('Bot added');
  expect(w.bots().map((key) => key.sign)).toEqual([bot.key()]);
});

it('goes on after a lost yes with Try again', async () => {
  const w = await world();
  await w.toCode();
  w.net.fail('/events');
  await w.page.press('Add');
  await w.page.sees('Couldn’t add the bot');
  expect(w.bots()).toEqual([]);
  await w.page.press('Try again');
  await w.page.sees('Bot added');
  expect(w.bots()).toHaveLength(1);
});

it('refuses a claim that the bot did not sign as it stands', async () => {
  const w = await world();
  const link = await w.toLink();
  await botOn(w.net).claim(link, { extra: { canKeepMaster: true } });
  await w.page.sees('The answer to this link isn’t right.');
  expect(w.bots()).toEqual([]);
});

it('leaves no bot behind when the page is closed on the way', async () => {
  const w = await world();
  await w.toCode();
  // The next visit knows nothing of the link.
  const root = document.createElement('div');
  await runMePage(mePage(w.net, w.phone, new Stage(root)));
  expect(root.textContent).toContain('Your devices');
  expect(root.textContent).not.toContain('Your bot');
  expect(w.bots()).toEqual([]);
});

it('keeps the link out of the address, the history, the storage and the console', async () => {
  const said: unknown[] = [];
  for (const kind of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, kind).mockImplementation((...args) => void said.push(...args));
  }
  onTestFinished(() => void vi.restoreAllMocks());
  const before = [location.href, history.length];
  const w = await world();
  const link = await w.toLink();
  const secret = link.split('#')[1];
  expect(link).toBe(`https://coasys.id/o#${secret}`);
  await botOn(w.net).claim(link);
  await w.page.press('Add');
  await w.page.sees('Bot added');
  expect([location.href, history.length]).toEqual(before);
  expect(document.title).not.toContain(secret);
  expect(JSON.stringify([said, { ...localStorage }, { ...sessionStorage }, w.phone.state.saved(), w.net.calls])).not.toContain(secret);
});

it('names a bot without the list, and never takes one for a host', async () => {
  const w = await world();
  const store = w.net.store;
  const link = await openBotLink({ vault: w.phone.vault, store });
  await botOn(w.net).claim(link.link);
  await link.claimed(new AbortController().signal);
  await link.add();
  const root = document.createElement('div');
  await runMePage(mePage(w.net, w.phone, new Stage(root)));
  expect(root.textContent).toMatch(/A bot \(d\d\)Your bot/);
  expect(root.textContent).not.toContain('Address missing');

  // The one key without a name is the bot's: a sign-in to a host the list does not know gives it no address.
  const { phone } = w;
  await phone.record.sync();
  const info = { name: 'Garden', runByCoasys: false } as HostInfo;
  await new PhoneHosts(phone.record, store, async () => phone.scid).signedIn('https://garden.example', async () => info);
  expect(phone.state.saved()?.pending ?? []).toEqual([]);
  expect((await phone.record.sync()).hosts).toEqual([]);
});
