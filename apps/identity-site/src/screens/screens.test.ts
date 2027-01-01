import {
  createLog,
  currentMaster,
  KelChain,
  masterEntropyFromWords,
  masterWords,
  recoveryKey,
} from '@coasys/identity-wasm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hostOn, linkStore, mePage, phoneWithIdentity, recordOn } from '../../tests/linkStore.ts';
import { person } from '../../tests/page.ts';
import { memoryBrowserKeyVault, memoryMasterVault, memoryRecordVault } from '../../tests/vault.ts';
import type { LinkedKey } from '../browserKey.ts';
import { liveKeys } from '../browsers.ts';
import type { CaptchaAnswer, CaptchaBox } from '../captcha.ts';
import { PhoneHosts } from '../hosts.ts';
import { checkFile } from '../keyLog.ts';
import { Stage } from '../look/parts.ts';
import { sealMaster, sealNext, withMaster } from '../masterVault.ts';
import type { PhoneRecord } from '../record.ts';
import { finishChange, Words } from '../rotation.ts';
import { StoreClient, StoreDown } from '../store.ts';
import { VouchError, type VouchFailure } from '../vouch.ts';
import { masterSigner } from '../webSigner.ts';
import { Screen } from './connect.ts';
import { type CreateDeps, runCreate } from './create.ts';
import { runMePage } from './me.ts';
import { CONTACT, UNKNOWN_TITLE } from './remove.ts';
import { type RestoreDeps, runRestore, wordsOf } from './restore.ts';
import { resumeChange } from './resume.ts';

type Net = ReturnType<typeof linkStore>;
const secretOf = (vault: ReturnType<typeof memoryMasterVault>['vault']) =>
  withMaster(vault, (master) => Array.from(master.secret));

describe('the create page', () => {
  const vouching = (verify: () => Promise<string> = async () => 'tok-1') => ({
    start: vi.fn(async (_email: string, _did: string, _captcha?: CaptchaAnswer): Promise<void> => undefined),
    verify: vi.fn(async (_email: string, _did: string, _code: string) => verify()),
  });
  const refuses = (failure: VouchFailure) => vouching(() => Promise.reject(new VouchError(failure)));

  /** `known`: the IDs that the store has a log of. */
  const start = async (over: Partial<CreateDeps> = {}, known: string[] = []) => {
    const root = document.createElement('div');
    const kept = memoryMasterVault();
    const net = linkStore();
    for (const scid of known) net.logs.set(scid, createLog(new Uint8Array(16).fill(5)).events as unknown[]);
    const vouch = vouching();
    const record = { begin: vi.fn(async () => ({})) as unknown as PhoneRecord['begin'] };
    let checks = 0;
    /** A captcha that is solved at once; each box has a token of its own. */
    const captcha = (did: string): CaptchaBox => {
      expect(did).toMatch(/^did:scid:coasys:1:/);
      const answer = { token: `t${++checks}`, nonce: 'n' };
      return {
        element: document.createElement('div'),
        answer: () => answer,
        failed: () => false,
        ask: () => undefined,
      };
    };
    await runCreate({
      stage: new Stage(root),
      vault: kept.vault,
      linked: memoryBrowserKeyVault().vault,
      vouch,
      store: net.store,
      record,
      captcha,
      pickPlaces: (from) => (from.includes(0) ? [0, 5, 11] : [1, 6, 10]),
      ...over,
    });
    const page = person(root);
    const toCode = async () => {
      page.type('a@example.org');
      await page.press('Send me a code');
      await page.sees('Enter the code');
      page.type('123 456');
      await page.press('Continue');
    };
    const shown = () => [...root.querySelectorAll('.words li')].map((li) => li.textContent);
    /** Taps `words` at the places the page asks for. */
    const tap = async (words: string[]) => {
      for (const group of root.querySelectorAll('.pick')) {
        const position = Number(/\d+/.exec(group.getAttribute('aria-label')!)![0]) - 1;
        [...group.querySelectorAll('button')].find((b) => b.textContent === words[position])!.click();
      }
      await page.press('Done');
    };
    return { root, kept, vouch, record, net, page, toCode, shown, tap };
  };

  it('asks for the email first: no words are shown and nothing is published before the check is done', async () => {
    const { page, root, net, kept } = await start();
    await page.sees('What’s your email?');
    expect(root.querySelector('.words')).toBeNull();
    expect(net.calls).toEqual([]);
    expect(kept.saved()).toBeUndefined();
  });

  it('checks the email, shows 12 words, checks the paper, and only then publishes and seals', async () => {
    const w = await start();
    await w.toCode();
    await w.page.sees('Write down your recovery phrase');
    const words = w.shown();
    expect(words).toHaveLength(12);
    const [email, did, captcha] = w.vouch.start.mock.calls[0];
    expect(captcha).toEqual({ token: 't1', nonce: 'n' });
    expect([email, did]).toEqual(['a@example.org', expect.stringMatching(/^did:scid:coasys:1:/)]);
    expect(w.vouch.verify).toHaveBeenCalledWith('a@example.org', did, '123456');
    expect(w.net.calls).toEqual([]);

    const posts: { events: unknown[]; vouch?: string }[] = [];
    const append = w.net.store.appendEvents.bind(w.net.store);
    vi.spyOn(w.net.store, 'appendEvents').mockImplementation(async (scid, events, vouch, header) => {
      posts.push({ events, vouch });
      expect(header).toBeUndefined();
      // Nothing is sealed before the store has the identity.
      expect(w.kept.saved()).toBeUndefined();
      await append(scid, events, vouch, header);
    });
    await w.page.press('I wrote them down');
    expect(w.shown()).toEqual([]);
    await w.tap(words);
    await w.page.sees('Your ID is ready');
    expect(posts).toMatchObject([{ vouch: 'tok-1', events: [{}] }]);
    const sealed = w.kept.saved()!;
    expect(`did:scid:coasys:1:${sealed.scid}`).toBe(did);
    expect(Object.keys(sealed).sort()).toEqual(['createdAt', 'index', 'scid', 'wrapKey', 'wrapped']);
    // The words are the real way back: the sealed key is the one they derive.
    const derived = currentMaster(masterEntropyFromWords(words), posts[0].events) as { secret: Uint8Array };
    expect(await secretOf(w.kept.vault)).toEqual(Array.from(derived.secret));
  });

  it('says that an address is used before anybody writes a word', async () => {
    const w = await start({ vouch: refuses({ kind: 'already-vouched' }) });
    await w.toCode();
    await w.page.sees('This address belongs to another ID');
    expect(w.shown()).toEqual([]);
    expect(w.net.calls).toEqual([]);
    expect([...w.root.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'I already have an ID',
      'Use another address',
    ]);
    await w.page.press('Use another address');
    await w.page.sees('One email address, one Coasys ID.');
  });

  it('keeps the person at the code step when the code is wrong, and sends a new one to the same address', async () => {
    const vouch = refuses({ kind: 'code', triesLeft: 2 });
    const w = await start({ vouch });
    await w.toCode();
    await w.page.sees('That code isn’t right. 2 tries left.');
    expect(w.shown()).toEqual([]);
    await w.page.press('I didn’t get a code');
    await w.page.sees('Look in your spam folder');
    await w.page.press('Send me a code');
    await w.page.sees('Enter the code');
    const [first, second] = vouch.start.mock.calls;
    expect(second.slice(0, 2)).toEqual(first.slice(0, 2));
    // Each mail takes a captcha of its own.
    expect([first[2]?.token, second[2]?.token]).toEqual(['t1', 't2']);
  });

  it('leads back to the address when the code is over, and sends nothing before the captcha is done', async () => {
    const ask = vi.fn();
    const w = await start({
      captcha: () => ({ element: document.createElement('div'), answer: () => undefined, failed: () => false, ask }),
    });
    w.page.type('a@example.org');
    await w.page.press('Send me a code');
    expect(ask).toHaveBeenCalledOnce();
    expect(w.vouch.start).not.toHaveBeenCalled();
    const over = await start({ vouch: refuses({ kind: 'expired' }) });
    await over.toCode();
    await over.page.sees('That code expired. Ask for a new one.');
    expect(over.root.querySelector<HTMLInputElement>('input[type=email]')?.value).toBe('a@example.org');
  });

  it('does not go on when a tapped word is wrong, and shows the words again on request', async () => {
    const w = await start();
    await w.toCode();
    await w.page.sees('Write these');
    const words = w.shown();
    await w.page.press('I wrote them down');
    await w.page.press('Done');
    await w.page.sees('Some words don’t match. Check your paper and try again.');
    // Other places than before, each with the right word and five that are not in the phrase.
    const groups = [...w.root.querySelectorAll('.pick')];
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Word 2', 'Word 7', 'Word 11']);
    for (const [i, group] of groups.entries()) {
      const offered = [...group.querySelectorAll('button')].map((b) => b.textContent);
      expect(offered).toHaveLength(6);
      expect(offered.filter((word) => words.includes(word))).toEqual([words[[1, 6, 10][i]]]);
    }
    expect(w.net.calls).toEqual([]);
    await w.page.press('Show the phrase again');
    expect(w.shown()).toEqual(words);
  });

  it('asks for the email once more when the check ran out meanwhile, and keeps the same words', async () => {
    const w = await start();
    await w.toCode();
    await w.page.sees('Write these');
    const words = w.shown();
    const real = w.net.store.appendEvents.bind(w.net.store);
    const refusing = new StoreClient(
      'https://store.test',
      'did:key:z',
      (async () => new Response('{"error":"vouch"}', { status: 403 })) as typeof fetch,
    );
    vi.spyOn(w.net.store, 'appendEvents')
      .mockImplementationOnce((...args) => refusing.appendEvents(...args))
      .mockImplementation(real);
    await w.page.press('I wrote them down');
    await w.tap(words);
    await w.page.sees('The email check expired');
    expect(w.kept.saved()).toBeUndefined();
    await w.toCode();
    await w.page.sees('Your ID is ready');
    const { scid } = createLog(masterEntropyFromWords(words)) as { scid: string };
    expect(w.kept.saved()).toMatchObject({ scid });
  });

  it('offers to try again when the store does not answer, and seals nothing before it does', async () => {
    const w = await start();
    await w.toCode();
    await w.page.sees('Write these');
    const words = w.shown();
    await w.page.press('I wrote them down');
    w.net.fail('POST /v1/logs');
    await w.tap(words);
    await w.page.sees('Couldn’t create your ID');
    expect(w.kept.saved()).toBeUndefined();
    await w.page.press('Try again');
    await w.page.sees('Your ID is ready');
  });

  it('keeps the identity when the list of devices cannot be saved, and says that it comes later', async () => {
    const w = await start({ record: { begin: () => Promise.reject(new TypeError('Failed to fetch')) } });
    await w.toCode();
    await w.page.sees('Write these');
    const words = w.shown();
    await w.page.press('I wrote them down');
    await w.tap(words);
    await w.page.sees('isn’t saved yet');
    expect(w.kept.saved()).toBeDefined();
  });

  it.each([
    ['"I already have an ID"', async (page: ReturnType<typeof person>) => page.press('I already have an ID')],
    ['leaving the page', async () => void window.dispatchEvent(new Event('pagehide'))],
  ] as const)('wipes the new key and its words on %s', async (_name, leave) => {
    const onRestore = vi.fn();
    const w = await start({ onRestore });
    const fill = vi.spyOn(Uint8Array.prototype, 'fill');
    await leave(w.page);
    const zeroed = fill.mock.contexts
      .filter((_, i) => fill.mock.calls[i][0] === 0)
      .map((bytes) => (bytes as Uint8Array).length);
    fill.mockRestore();
    // The 16 bytes behind the words, and the 32 of the key.
    expect(zeroed).toEqual(expect.arrayContaining([16, 32]));
  });

  it('seals nothing that was wiped when the page was left during the publish', async () => {
    const w = await start();
    await w.toCode();
    await w.page.sees('Write these');
    const words = w.shown();
    const append = w.net.store.appendEvents.bind(w.net.store);
    vi.spyOn(w.net.store, 'appendEvents').mockImplementation(async (...args) => {
      window.dispatchEvent(new Event('pagehide'));
      await append(...args);
    });
    await w.page.press('I wrote them down');
    await w.tap(words);
    await w.page.sees('Your ID exists, but not here');
    expect(w.kept.saved()).toBeUndefined();
  });

  describe('the time limit of the words', () => {
    const MINUTE = 60_000;
    beforeEach(
      () => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true }),
    );
    afterEach(() => void vi.useRealTimers());

    it('wipes the words ten minutes after they were shown, also on the paper check, and publishes nothing', async () => {
      const w = await start();
      await w.toCode();
      await w.page.sees('Write these');
      await vi.advanceTimersByTimeAsync(9 * MINUTE);
      await w.page.press('I wrote them down');
      const fill = vi.spyOn(Uint8Array.prototype, 'fill');
      await vi.advanceTimersByTimeAsync(MINUTE + 1000);
      await w.page.sees('Time ran out');
      const zeroed = fill.mock.contexts
        .filter((_, i) => fill.mock.calls[i][0] === 0)
        .map((bytes) => (bytes as Uint8Array).length);
      fill.mockRestore();
      expect(zeroed).toEqual(expect.arrayContaining([16, 32]));
      expect(w.shown()).toEqual([]);
      expect(w.root.querySelector('.pick')).toBeNull();
      expect(w.net.calls).toEqual([]);
      expect(w.kept.saved()).toBeUndefined();
      // The start again, with an ID of its own.
      await w.page.press('Start again');
      await w.page.sees('What’s your email?');
    });

    it('lets a publish that began go to its end', async () => {
      const w = await start();
      await w.toCode();
      await w.page.sees('Write these');
      const words = w.shown();
      await w.page.press('I wrote them down');
      await w.tap(words);
      await w.page.sees('Your ID is ready');
      await vi.advanceTimersByTimeAsync(11 * MINUTE);
      expect(w.page.text()).toContain('Your ID is ready');
    });
  });

  it('leads back to the app that sent the person', async () => {
    const go = vi.fn();
    const w = await start({ goOn: { text: 'Continue to Coasys', go } });
    await w.toCode();
    await w.page.sees('Write these');
    const words = w.shown();
    await w.page.press('I wrote them down');
    await w.tap(words);
    await w.page.press('Continue to Coasys');
    expect(go).toHaveBeenCalledOnce();
  });

  it('publishes no second ID when another tab got one while the person was writing', async () => {
    const w = await start({}, ['other']);
    await w.toCode();
    await w.page.sees('Write these');
    const words = w.shown();
    await w.page.press('I wrote them down');
    await sealMaster(w.kept.vault, 'other', { index: 0, secret: new Uint8Array(32).fill(7) });
    await w.tap(words);
    await w.page.sees('You already have an ID here');
    // Only the read that asks whether the store knows the other ID; nothing is published.
    expect(w.net.calls).toEqual(['GET /v1/logs/other']);
    expect(w.kept.saved()).toMatchObject({ scid: 'other' });
  });

  it('does not start in a linked browser, which has an ID too', async () => {
    const w = await start({ linked: { load: async () => ({ scid: 'QmLinked' }) as LinkedKey } }, ['QmLinked']);
    expect(w.page.text()).toContain('You already have an ID here');
  });

  it('sends an ID that the store does not know to /me, and offers no way into it', async () => {
    const kept = memoryMasterVault();
    await sealMaster(kept.vault, 'gone', { index: 0, secret: new Uint8Array(32).fill(7) });
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
    const w = await start({ vault: kept.vault });
    expect(replace).toHaveBeenCalledWith('/me');
    replace.mockRestore();
    expect(w.page.text()).not.toContain('Open it');
    expect(w.net.calls).toEqual(['GET /v1/logs/gone']);
    expect(w.vouch.start).not.toHaveBeenCalled();
  });

  it('still offers to open the ID when the store cannot be reached', async () => {
    const kept = memoryMasterVault();
    await sealMaster(kept.vault, 'old', { index: 0, secret: new Uint8Array(32).fill(7) });
    const net = linkStore();
    net.fail('/v1/logs/old');
    const w = await start({ vault: kept.vault, store: net.store });
    expect(w.page.text()).toContain('You already have an ID here');
  });

  it('does not start when this browser already holds an identity', async () => {
    const kept = memoryMasterVault();
    await sealMaster(kept.vault, 'old', { index: 0, secret: new Uint8Array(32).fill(7) });
    const w = await start({ vault: kept.vault }, ['old']);
    expect(w.page.text()).toContain('You already have an ID here');
    // Two ways on: to it, or away from it.
    expect([...w.root.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Open it', '/me'],
      ['Use a different ID', '/me#remove'],
    ]);
    expect(w.vouch.start).not.toHaveBeenCalled();
  });
});

describe('the me page for an ID that the store does not know', () => {
  const unknownPhone = async () => {
    const net = linkStore();
    const phone = await phoneWithIdentity(net);
    net.logs.delete(phone.scid);
    const root = document.createElement('div');
    return { net, phone, root, page: person(root) };
  };

  it('says so, names no server, and offers Try again, Remove it and the contact', async () => {
    const { net, phone, root, page } = await unknownPhone();
    await runMePage(mePage(net, phone, new Stage(root)));
    await page.sees('Can’t find this ID');
    expect(root.textContent).toContain('It’s still on this device. Try again in a few minutes. If it’s still missing, email contact@coasys.org.');
    expect(root.textContent).not.toMatch(/server|\bstore\b|\blog\b|development|staging|live/i);
    expect([...root.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Try again', 'Remove it']);
    expect(root.querySelector('a')?.getAttribute('href')).toBe(`mailto:${CONTACT}`);
  });

  it('removes the ID from this device after the warning step and leads on to making a new one', async () => {
    const { net, phone, root, page } = await unknownPhone();
    const removed = vi.fn();
    await runMePage({ ...mePage(net, phone, new Stage(root)), onRemoved: removed });
    await page.press('Remove it');
    await page.sees('Remove this ID from this device?');
    expect(removed).not.toHaveBeenCalled();
    await page.press('Remove it');
    await page.sees('Removed from this phone');
    expect(removed).toHaveBeenCalledOnce();
    expect(await withMaster(phone.vault, async () => true).catch(() => false)).toBe(false);
    expect([...root.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Create an ID', '/create'],
      ['I already have one', '/restore'],
    ]);
    // Nothing was written to the store.
    expect(net.calls.filter((call) => call.startsWith('POST') || call.startsWith('PUT'))).toEqual([]);
  });

  it('gives the same ID’s phrase a restore message that names no server either', async () => {
    const { net, phone } = await unknownPhone();
    const kept = memoryMasterVault();
    const r = await restoreOn(net, { ...kept, ...recordOn(net, kept.vault) }).open();
    await r.give(masterWords(phone.entropy));
    await r.page.sees('No ID uses this recovery phrase. Check the words, or create a new ID.');
    expect(r.page.text()).not.toMatch(/server|Coasys can’t find|Remove it/);
  });

  it('tries the store again when Try again is pressed', async () => {
    const { net, phone, root, page } = await unknownPhone();
    await runMePage(mePage(net, phone, new Stage(root)));
    await page.sees(UNKNOWN_TITLE);
    const asked = net.calls.length;
    await page.press('Try again');
    await vi.waitFor(() => expect(net.calls.length).toBeGreaterThan(asked));
    await page.sees(UNKNOWN_TITLE);
    await page.press('Remove it');
    await page.sees('Remove this ID from this device?');
    expect(root.textContent).toContain('This device may have the only copy of your master key. If your ID comes back, you need your recovery phrase to use it.');
    expect(root.textContent).not.toMatch(/server/i);
    expect(await withMaster(phone.vault, async () => true)).toBe(true);
    await page.press('Keep it');
    await page.sees(UNKNOWN_TITLE);
    expect(await withMaster(phone.vault, async () => true)).toBe(true);
    await page.press('Remove it');
    await page.press('Remove it');
    await page.sees('Removed from this phone');
    expect(await withMaster(phone.vault, async () => true).catch(() => false)).toBe(false);
  });

  it('erases nothing when /me#remove is only opened: the erase waits for the press', async () => {
    const { net, phone, root, page } = await unknownPhone();
    await runMePage({ ...mePage(net, phone, new Stage(root)), removing: true });
    await page.sees(UNKNOWN_TITLE);
    expect(await withMaster(phone.vault, async () => true)).toBe(true);
    await page.press('Remove it');
    await page.press('Remove it');
    await page.sees('Removed from this phone');
    expect(await withMaster(phone.vault, async () => true).catch(() => false)).toBe(false);
  });

  it('still asks about the words for an ID that the store knows', async () => {
    const net = linkStore();
    const phone = await phoneWithIdentity(net);
    const root = document.createElement('div');
    await runMePage({ ...mePage(net, phone, new Stage(root)), removing: true });
    await person(root).sees('Remove this ID from this phone?');
  });
});

/** An old phone with a list and one host, and a new phone whose person has the 12 words. */
async function twoPhones() {
  const net = linkStore();
  const old = await phoneWithIdentity(net);
  await old.record.begin(recoveryKey(old.entropy));
  const garden = hostOn(net);
  const signIn = (phone: Pick<typeof old, 'vault' | 'record'>) =>
    masterSigner({
      vault: phone.vault,
      store: net.store,
      executor: () => garden.executor,
      hosts: new PhoneHosts(phone.record, net.store, async () => old.scid),
    }).login({
      request: { codeChallenge: 'pkce', app: { appId: 'we' } } as never,
      app: { origin: 'https://coasys.app', name: 'Coasys', callbacks: ['https://coasys.app/'] },
      origin: 'https://coasys.app',
      capabilities: [],
      host: 'garden.example',
      mayAdd: true,
      screen: new Screen(new Stage(document.createElement('div'))),
      nowSeconds: 1_700_000_000,
    });
  await signIn(old);
  const kept = memoryMasterVault();
  const fresh = { ...kept, ...recordOn(net, kept.vault) };
  return { net, old, fresh, signIn, words: masterWords(old.entropy) };
}

function restoreOn(
  net: Net,
  phone: Pick<Awaited<ReturnType<typeof twoPhones>>['fresh'], 'vault' | 'state' | 'record'>,
) {
  const deps = (over: Partial<RestoreDeps> = {}): RestoreDeps => ({
    stage: new Stage(document.createElement('div')),
    vault: phone.vault,
    state: phone.state.vault,
    store: net.store,
    record: phone.record,
    sleep: async () => undefined,
    ...over,
  });
  const open = async (over: Partial<RestoreDeps> = {}) => {
    const all = deps(over);
    await runRestore(all);
    const page = person(all.stage.root);
    const inputs = () => [...all.stage.root.querySelectorAll<HTMLInputElement>('.word input')];
    const held = () => inputs().map((input) => input.value);
    /** Types `text` into field `at` (from 0), as one change. */
    const type = (at: number, text: string, inputType = 'insertText') => {
      inputs()[at].focus();
      inputs()[at].value = text;
      inputs()[at].dispatchEvent(new InputEvent('input', { inputType, bubbles: true }));
    };
    /** Pastes `words` into the first field and sends them. */
    const give = async (words: string[], submit = 'Restore my ID') => {
      await page.sees('of 12 words');
      type(0, words.join(' '));
      await page.press(submit);
    };
    const tick = (name: string) => {
      const line = [...all.stage.root.querySelectorAll('.choices label')].find((l) => l.textContent.includes(name))!;
      line.querySelector('input')!.checked = true;
    };
    return { root: all.stage.root, page, give, tick, inputs, held, type };
  };
  return { open, deps };
}
const masters = (net: Net, scid: string) => {
  const chain = KelChain.fold(net.logs.get(scid)!);
  const { masters } = chain.state() as { masters: { sign: string }[] };
  chain.free();
  return masters.length;
};

describe('the restore page', () => {
  it('puts the key back and opens the list when the old phone is still there, and changes nothing in the key', async () => {
    const { net, old, fresh, words } = await twoPhones();
    const r = await restoreOn(net, fresh).open();
    await r.give([`  ${words.join('  ').toUpperCase()}\n`]);
    // No field is on the page while the person decides.
    await r.page.sees('Where is your old phone?');
    expect(r.inputs()).toEqual([]);
    await r.page.press('I still have it');
    await r.page.sees('Welcome back');
    expect(fresh.saved()).toMatchObject({ scid: old.scid, index: 0 });
    expect(await secretOf(fresh.vault)).toEqual(await secretOf(old.vault));
    expect(masters(net, old.scid)).toBe(1);
    expect((await fresh.record.sync()).hosts.map((h) => h.name)).toEqual(['Garden']);
  });

  it('locks the lost phone out, keeps the host the person ticked, and shows its address', async () => {
    const { net, old, fresh, words, signIn } = await twoPhones();
    const r = await restoreOn(net, fresh).open();
    await r.give(words);
    await r.page.press('Lock it out');
    await r.page.sees('What do you still have?');
    // Nothing is ticked for the person.
    expect(r.root.querySelectorAll('input:checked')).toHaveLength(0);
    expect(r.page.text()).toContain('It can do everything in your name until you finish.');
    r.tick('Garden');
    await r.page.press('Lock out the rest');
    await r.page.sees('Old phone locked out');
    expect(r.page.text()).toContain('garden.example');
    expect(r.page.text()).toContain('several minutes');

    expect(masters(net, old.scid)).toBe(2);
    expect(fresh.saved()).toMatchObject({ scid: old.scid, index: 1 });
    expect(fresh.waiting()).toBeUndefined();
    const live = (await liveKeys(net.store, old.scid)).map((k) => k.id).sort();
    expect(live).toEqual(['d2', 'd3']);
    expect((await fresh.record.sync()).hosts.map((h) => h.name)).toEqual(['Garden']);
    expect((await signIn(fresh)).code).toBe('code-1');
    await expect(signIn(old)).rejects.toThrow('This browser has an old master key');
    // The old phone's own page says what happened.
    const root = document.createElement('div');
    await runMePage(mePage(net, old, new Stage(root)));
    expect(root.textContent).toContain('This browser no longer holds your ID');
  });

  it('has the new key sealed before anything is published, and goes on after a closed page without the words', async () => {
    const { net, old, fresh, words } = await twoPhones();
    const { open, deps } = restoreOn(net, fresh);
    // The page closes while the store does not answer: the append is lost, and so is every read after it.
    const append = vi.spyOn(net.store, 'appendEvents').mockImplementation(async () => {
      expect(fresh.waiting()).toMatchObject({ index: 1, scid: old.scid });
      throw new TypeError('Failed to fetch');
    });
    const r = await open();
    await r.give(words);
    await r.page.press('Lock it out');
    await r.page.press('Lock out the rest');
    await r.page.sees('Master key not replaced yet');
    expect(r.page.text()).toContain('can still do everything in your name');
    expect(masters(net, old.scid)).toBe(1);
    expect(JSON.stringify(fresh.waiting()!.pending)).not.toContain(words[0]);
    append.mockRestore();

    // The next visit, of any page.
    const stage = new Stage(document.createElement('div'));
    await resumeChange(stage, deps());
    expect(masters(net, old.scid)).toBe(2);
    expect(fresh.saved()).toMatchObject({ index: 1 });
    expect(fresh.waiting()).toBeUndefined();
  });

  it('counts a change whose answer was lost as done, when the log has it', async () => {
    const { net, old, fresh, words } = await twoPhones();
    const append = net.store.appendEvents.bind(net.store);
    let lost = 0;
    vi.spyOn(net.store, 'appendEvents').mockImplementation(async (...args) => {
      await append(...args);
      if (!lost++) throw new TypeError('Failed to fetch');
    });
    const r = await restoreOn(net, fresh).open();
    await r.give(words);
    await r.page.press('Lock it out');
    await r.page.press('Lock out the rest');
    await r.page.sees('Old phone locked out');
    expect(masters(net, old.scid)).toBe(2);
  });

  it('asks again when a device was added while the person was choosing', async () => {
    const { net, old, fresh, words } = await twoPhones();
    const r = await restoreOn(net, fresh).open();
    await r.give(words);
    await r.page.press('Lock it out');
    await r.page.sees('What do you still have?');
    r.tick('Garden');
    // The thief is faster: a key of their own, added with the old master key.
    await recordOn(net, old.vault, memoryRecordVault())
      .record.sync()
      .catch(() => undefined);
    await r.page.press('Lock out the rest');
    await r.page.sees('A device was added while you were choosing');
    expect(masters(net, old.scid)).toBe(1);
    // What was ticked stays ticked; the new one is not.
    expect(r.root.querySelectorAll('.choices label')).toHaveLength(3);
    expect(r.root.querySelectorAll('input:checked')).toHaveLength(1);
    await r.page.press('Lock out the rest');
    await r.page.sees('Old phone locked out');
    expect((await liveKeys(net.store, old.scid)).map((k) => k.id).sort()).toEqual(['d2', 'd4']);
  });

  it('builds the change again when another one took its place', async () => {
    const { net, old, fresh, words } = await twoPhones();
    const append = net.store.appendEvents.bind(net.store);
    const { removeKey } = await import('../browsers.ts');
    let first = true;
    vi.spyOn(net.store, 'appendEvents').mockImplementation(async (scid, events, ...rest) => {
      if (first) {
        first = false;
        // The old phone removes the host just before the change arrives.
        await removeKey({ vault: old.vault, store: net.store }, old.scid, 'd2');
      }
      await append(scid, events, ...rest);
    });
    const r = await restoreOn(net, fresh).open();
    await r.give(words);
    await r.page.press('Lock it out');
    await r.page.sees('What do you still have?');
    await r.page.press('Lock out the rest');
    await r.page.sees('Old phone locked out');
    // One key further than the first try: the store has noted a fork for that one.
    expect(fresh.saved()).toMatchObject({ index: 2 });
    expect((await liveKeys(net.store, old.scid)).map((k) => k.id)).toEqual(['d3']);
  });

  it('keeps the change that settled and no other, when a second tab has sealed a newer one', async () => {
    const { old } = await twoPhones();
    const seal = (index: number) =>
      sealNext(old.vault, old.scid, { index, secret: new Uint8Array(32).fill(index) }, { events: [index] });
    await seal(1);
    const settled = (await old.vault.next())!;
    await seal(1);
    expect(await old.vault.exclusive((tx) => tx.keepNext(settled))).toBe(false);
    await old.vault.exclusive((tx) => tx.dropNext(settled));
    expect((await old.vault.load())!.index).toBe(0);
    const newer = (await old.vault.next())!;
    expect(newer.wrapped.iv).not.toEqual(settled.wrapped.iv);
    expect(await old.vault.exclusive((tx) => tx.keepNext(newer))).toBe(true);
    expect((await old.vault.load())!.index).toBe(1);
  });

  it('leaves nothing waiting when the store refuses the change for good', async () => {
    const { net, old, fresh, words } = await twoPhones();
    const refusing = new StoreClient(
      'https://store.test',
      'did:key:z',
      (async () => new Response('{"error":"pow"}', { status: 400 })) as typeof fetch,
    );
    vi.spyOn(net.store, 'appendEvents').mockImplementation((...args) => refusing.appendEvents(...args));
    const r = await restoreOn(net, fresh).open();
    await r.give(words);
    await r.page.press('Lock it out');
    await r.page.press('Lock out the rest');
    await r.page.sees('Your master key wasn’t replaced (pow). Nothing changed.');
    expect(fresh.waiting()).toBeUndefined();
    expect(masters(net, old.scid)).toBe(1);
    expect(await finishChange(restoreOn(net, fresh).deps())).toBe('none');
  });

  it('shows nothing of a refusal by the store that is not one of its codes', async () => {
    const { net, fresh, words } = await twoPhones();
    const refusing = new StoreClient(
      'https://store.test',
      'did:key:z',
      (async () => new Response('{"error":"abandon ability able"}', { status: 400 })) as typeof fetch,
    );
    vi.spyOn(net.store, 'appendEvents').mockImplementation((...args) => refusing.appendEvents(...args));
    const r = await restoreOn(net, fresh).open();
    await r.give(words);
    await r.page.press('Lock it out');
    await r.page.press('Lock out the rest');
    await r.page.sees('Your master key wasn’t replaced (400). Nothing changed.');
    expect(r.page.text()).not.toContain('abandon');
  });

  it('changes the key on a phone that is still there, and keeps that phone without asking', async () => {
    const { net, old, words } = await twoPhones();
    const r = await restoreOn(net, old).open({ wants: 'change' });
    await r.give(words, 'Continue');
    await r.page.sees('What do you still have?');
    // This phone's own entry is not in the question.
    expect(r.root.querySelectorAll('.choices label')).toHaveLength(1);
    r.tick('Garden');
    await r.page.press('Lock out the rest');
    await r.page.sees('Master key replaced');
    expect((await liveKeys(net.store, old.scid)).map((k) => k.id).sort()).toEqual(['d1', 'd2']);
    expect((await old.record.sync()).hosts.map((h) => h.name)).toEqual(['Garden']);
  });

  it('starts a new list only when the person agrees, when the words do not open the one there is', async () => {
    const net = linkStore();
    const old = await phoneWithIdentity(net);
    // Whoever holds the key can seal the list to other words.
    await old.record.begin(recoveryKey(new Uint8Array(16).fill(9)));
    const kept = memoryMasterVault();
    const fresh = { ...kept, ...recordOn(net, kept.vault) };
    const words = masterWords(old.entropy);
    const r = await restoreOn(net, fresh).open();
    await r.give(words);
    await r.page.press('Lock it out');
    await r.page.press('Lock out the rest');
    await r.page.sees('Your list doesn’t open');
    expect(r.page.text()).toContain('all names and addresses are lost');
    await r.page.press('Start a new list');
    await r.page.sees('Old phone locked out');
    expect((await fresh.record.sync()).recoverable).toBe(true);
  });

  it('asks before it replaces another identity', async () => {
    const { net, old, fresh, words } = await twoPhones();
    await sealMaster(fresh.vault, 'other', { index: 0, secret: new Uint8Array(32).fill(9) });
    const r = await restoreOn(net, fresh).open();
    await r.give(words);
    await r.page.sees('This browser holds another ID');
    expect(fresh.saved()).toMatchObject({ scid: 'other' });
    await r.page.press('Replace it');
    await r.page.press('I still have it');
    await r.page.sees('Welcome back');
    expect(fresh.saved()).toMatchObject({ scid: old.scid });
  });

  it('restores the identity when the list does not load, and asks for the words again', async () => {
    const { net, old, fresh, words } = await twoPhones();
    const restore = vi.fn((_entropy: Uint8Array) => Promise.reject(new TypeError('Failed to fetch')));
    const r = await restoreOn(net, fresh).open({ record: Object.assign(Object.create(fresh.record), { restore }) });
    await r.give(words);
    await r.page.press('I still have it');
    await r.page.sees('didn’t open');
    expect(fresh.saved()).toMatchObject({ scid: old.scid });
    // The words are not kept for the retry.
    await vi.waitFor(() => expect(restore.mock.calls[0][0].every((b) => b === 0)).toBe(true));
    await r.page.press('Enter recovery phrase');
    expect(r.held()).toEqual(Array(12).fill(''));
  });

  it('waits for a list that takes long, says so, and does not call it lost while it is being saved', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
      const { net, fresh, words } = await twoPhones();
      let saved = false;
      // A slow phone network: the list is saved, 40 s after it began.
      const restore = vi.fn(async (entropy: Uint8Array, options?: { startOver?: boolean }) => {
        const [listed] = await Promise.all([
          fresh.record.restore(entropy, options),
          new Promise((resolve) => setTimeout(resolve, 40_000)),
        ]);
        saved = true;
        return listed;
      });
      const r = await restoreOn(net, fresh).open({ record: Object.assign(Object.create(fresh.record), { restore }) });
      await r.give(words);
      await r.page.press('I still have it');
      await r.page.sees('Opening your list of devices');
      await vi.advanceTimersByTimeAsync(31_000);
      await r.page.sees('This is taking longer than usual. Keep this page open.');
      expect(r.page.text()).not.toContain('didn’t open');
      await vi.advanceTimersByTimeAsync(10_000);
      await r.page.sees('Welcome back');
      expect(saved).toBe(true);
      expect(r.page.text()).not.toContain('didn’t open');
      expect((await fresh.record.sync()).hosts.map((h) => h.name)).toEqual(['Garden']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the list without waiting for the apps that get the master key', async () => {
    const { net, fresh, words } = await twoPhones();
    let opened = false;
    const restore = vi.fn(async (entropy: Uint8Array, options?: { startOver?: boolean }) => {
      const listed = await fresh.record.restore(entropy, options);
      opened = true;
      return listed;
    });
    // Once the list is saved, the store stops answering: what is sent to the apps after it never ends.
    const events = net.store.events.bind(net.store);
    let answer = (): void => undefined;
    const silent = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(net.store, 'events').mockImplementation(async (scid) => {
      if (opened) await silent;
      return events(scid);
    });
    const r = await restoreOn(net, fresh).open({ record: Object.assign(Object.create(fresh.record), { restore }) });
    await r.give(words);
    await r.page.press('I still have it');
    await r.page.sees('Welcome back');
    expect(r.page.text()).not.toContain('didn’t open');
    answer();
  });

  describe('the twelve fields', () => {
    const page = async () => {
      const { net, fresh, words } = await twoPhones();
      const r = await restoreOn(net, fresh).open();
      return { net, fresh, words, ...r };
    };
    const offered = (root: HTMLElement) => [...root.querySelectorAll('.suggest button')].map((b) => b.textContent);
    const press = (input: HTMLInputElement, key: string) =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

    it('are numbered, named by their number, and keep the browser out of it', async () => {
      const r = await page();
      expect(r.inputs().map((i) => i.getAttribute('aria-label'))).toEqual(
        Array.from({ length: 12 }, (_, i) => `Word ${i + 1}`),
      );
      for (const input of r.inputs()) {
        expect(
          ['autocomplete', 'autocapitalize', 'autocorrect', 'spellcheck'].map((name) => input.getAttribute(name)),
        ).toEqual(['off', 'none', 'off', 'false']);
        expect(input.name).toBe('');
      }
    });

    it('offer at most four words, and fill none of them in', async () => {
      const r = await page();
      r.type(0, 'a');
      expect(offered(r.root)).toEqual(['abandon', 'ability', 'able', 'about']);
      expect(r.held()[0]).toBe('a');
      // Four letters name one word: it is offered, and the field holds what was typed.
      r.type(0, 'aban');
      expect(r.held()[0]).toBe('aban');
      expect(offered(r.root)).toEqual(['abandon']);
      expect(document.activeElement).toBe(r.inputs()[0]);
    });

    it('keep the focus in a field whose word is typed in full', async () => {
      const r = await page();
      r.type(0, 'cabin');
      expect(r.held().slice(0, 2)).toEqual(['cabin', '']);
      expect(document.activeElement).toBe(r.inputs()[0]);
      expect(r.root.querySelector('.suggest button')).toBeNull();
      // What is typed on stays in that field.
      r.type(0, 'cabinz');
      expect(r.held().slice(0, 2)).toEqual(['cabinz', '']);
      expect(r.inputs()[0].getAttribute('aria-invalid')).toBe('true');
    });

    it('fill a word only when it is tapped, and keep the focus in its field', async () => {
      const r = await page();
      r.type(0, 'ca');
      expect(offered(r.root)).toContain('cable');
      expect(r.held()[0]).toBe('ca');
      await r.page.press('cable');
      expect(r.held()[0]).toBe('cable');
      expect(document.activeElement).toBe(r.inputs()[0]);
      expect(r.root.querySelector('.suggest button')).toBeNull();
    });

    it('go to the next field on the key for next and on a space, and complete nothing', async () => {
      const r = await page();
      r.type(0, 'car');
      press(r.inputs()[0], 'Enter');
      expect(document.activeElement).toBe(r.inputs()[1]);
      r.type(1, 'ab');
      press(r.inputs()[1], ' ');
      expect(document.activeElement).toBe(r.inputs()[2]);
      // A phone's keyboard that sends no key for a space puts it in the field.
      r.type(2, 'zo ');
      expect(document.activeElement).toBe(r.inputs()[3]);
      expect(r.held().slice(0, 4)).toEqual(['car', 'ab', 'zo', '']);
      // A space in an empty field goes nowhere.
      press(r.inputs()[3], ' ');
      expect(document.activeElement).toBe(r.inputs()[3]);
    });

    it('send from the last field on done only with twelve list words, and empty nothing', async () => {
      const r = await page();
      r.type(0, r.words.slice(0, 11).join(' '));
      r.type(11, r.words[11].slice(0, 2));
      const before = r.net.calls.length;
      press(r.inputs()[11], 'Enter');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(r.net.calls).toHaveLength(before);
      expect(r.held()).toEqual([...r.words.slice(0, 11), r.words[11].slice(0, 2)]);
      expect(document.activeElement).toBe(r.inputs()[11]);
      r.type(11, r.words[11]);
      press(r.inputs()[11], 'Enter');
      await r.page.sees('Where is your old phone?');
    });

    it('keep the focus where it is when the twelfth word is in, and say so without taking it', async () => {
      const r = await page();
      const said = r.root.querySelector('.phrase .unseen')!;
      expect(said.getAttribute('aria-live')).toBe('polite');
      r.words.forEach((word, i) => r.type(i, word));
      expect(r.held()).toEqual(r.words);
      expect(document.activeElement).toBe(r.inputs()[11]);
      expect(said.textContent).toBe('All 12 words are in.');
      expect(r.page.text()).toContain('12 of 12 words');
    });

    it('mark a word that the list lacks at once, say which one was meant, and send nothing', async () => {
      const r = await page();
      const before = r.net.calls.length;
      r.type(0, r.words.map((w, i) => (i === 6 ? 'cabim' : w)).join(' '));
      await r.page.sees('Word 7 isn’t in the list. Did you mean “cabin”?');
      expect(r.inputs()[6].getAttribute('aria-invalid')).toBe('true');
      expect(r.root.querySelector('.phrase [role="alert"]')!.textContent).toContain('Word 7');
      await r.page.press('Restore my ID');
      expect(r.net.calls).toHaveLength(before);
      expect(document.activeElement).toBe(r.inputs()[6]);
      await r.page.press('cabin');
      expect(r.held()[6]).toBe('cabin');
      expect(r.page.text()).not.toContain('isn’t in the list');
      r.type(0, 'qx');
      expect(r.inputs()[0].getAttribute('aria-invalid')).toBe('true');
    });

    it('fill from a paste into any field, numbers and line breaks and all', async () => {
      const r = await page();
      const paper = r.words.map((w, i) => `${i + 1}. ${w.toUpperCase()}`).join('\n');
      const paste = new Event('paste', { bubbles: true, cancelable: true });
      Object.assign(paste, { clipboardData: { getData: () => paper } });
      r.inputs()[8].focus();
      r.inputs()[8].dispatchEvent(paste);
      expect(r.held()).toEqual(r.words);
      expect(document.activeElement).toBe(r.inputs()[8]);
    });

    it('do not cut a paste of more than twelve words', async () => {
      const r = await page();
      r.type(3, [...r.words, 'zoo'].join(' '));
      expect(r.page.text()).toContain('That is 13 words. Paste exactly 12.');
      expect(r.held()).toEqual(Array(12).fill(''));
    });

    it('stay as they are while a word is mended, and fill nothing in', async () => {
      const r = await page();
      r.type(0, r.words.join(' '));
      r.type(4, 'abando', 'deleteContentBackward');
      expect(r.held()[4]).toBe('abando');
      r.type(4, 'zebr');
      expect(r.held()).toEqual(r.words.map((w, i) => (i === 4 ? 'zebr' : w)));
      expect(document.activeElement).toBe(r.inputs()[4]);
      // Leaving the field fills nothing in either: it is marked, with the word that was meant.
      r.inputs()[5].focus();
      expect(r.held()[4]).toBe('zebr');
      expect(r.inputs()[4].getAttribute('aria-invalid')).toBe('true');
    });

    it('name the first field that is empty', async () => {
      const r = await page();
      await r.give(['abandon', 'ability', 'able']);
      await r.page.sees('Word 4 is missing. You need all 12.');
      expect(document.activeElement).toBe(r.inputs()[3]);
    });

    it('are emptied by Clear all', async () => {
      const r = await page();
      r.type(0, r.words.join(' '));
      await r.page.press('Clear all');
      expect(r.held()).toEqual(Array(12).fill(''));
    });
  });

  describe('why it did not work', () => {
    const tried = async (over: Partial<RestoreDeps> = {}, words?: string[]) => {
      const w = await twoPhones();
      const r = await restoreOn(w.net, w.fresh).open(over);
      await r.give(words ?? w.words);
      return { ...w, ...r };
    };
    const stored = (r: { held: () => string[] }) => r.held().filter(Boolean).length;

    it('twelve list words that do not belong together: says so, sends nothing, keeps them', async () => {
      const w = await twoPhones();
      const before = w.net.calls.length;
      const r = await restoreOn(w.net, w.fresh).open();
      await r.give(Array.from({ length: 12 }, () => 'zebra'));
      await r.page.sees('One word is wrong or two are swapped.');
      await r.page.sees('R-PHRASE');
      expect(w.net.calls).toHaveLength(before);
      expect(stored(r)).toBe(12);
    });

    it('no ID uses the phrase: one message that names no server', async () => {
      const r = await tried({}, masterWords(new Uint8Array(16).fill(77)));
      await r.page.sees('No ID uses this recovery phrase. Check the words, or create a new ID.');
      expect(r.page.text()).not.toMatch(/server|Coasys can’t find/);
      expect(r.page.text()).toContain('R-NONE');
      expect(r.fresh.saved()).toBeUndefined();
      expect(stored(r)).toBe(12);
    });

    it.each([
      ['no connection', () => new TypeError('Load failed'), 'R-NET'],
      ['an error of its own', () => new StoreDown('store answered 503', 503), 'R-NET-503'],
    ])('the server does not answer: %s', async (_, failure, code) => {
      const w = await twoPhones();
      vi.spyOn(w.net.store, 'keyOwner').mockRejectedValue(failure());
      const r = await restoreOn(w.net, w.fresh).open();
      await r.give(w.words);
      await r.page.sees('Coasys didn’t answer.');
      expect(r.page.text()).toContain(code);
      expect(r.page.text()).not.toContain('Load failed');
      expect(stored(r)).toBe(12);
    });

    it.each([
      ['NotMaster', 'This ID was replaced.', 'R-REPLACED'],
      ['Ended', 'This ID was closed for good', 'R-CLOSED'],
    ])('the core says %s', async (reason, said, code) => {
      const w = await twoPhones();
      vi.spyOn(Words, 'open').mockRejectedValueOnce({ code: 'master', reason });
      const r = await restoreOn(w.net, w.fresh).open();
      await r.give(w.words);
      await r.page.sees(said);
      expect(r.page.text()).toContain(code);
    });

    it('this phone does not keep the key: says so, with the browser’s name for the fault and nothing else', async () => {
      const w = await twoPhones();
      const vault = {
        ...w.fresh.vault,
        exclusive: async () => {
          throw new DOMException('private-detail', 'DataCloneError');
        },
      };
      const r = await restoreOn(w.net, w.fresh).open({ vault });
      await r.give(w.words);
      await r.page.press('I still have it');
      await r.page.sees('This phone couldn’t keep the key.');
      expect(r.page.text()).toContain('R-SAVE-DataCloneError');
      expect(r.page.text()).not.toContain('private-detail');
      expect(stored(r)).toBe(12);
    });

    it.each([
      ['an error nobody wrote for a person', (text: string) => new Error(text), 'R-OTHER'],
      ['a thrown object', (text: string) => ({ message: text, reason: text }), 'R-OTHER'],
      ['a failure of the core', (text: string) => ({ message: text, reason: 'BadSignature' }), 'R-BadSignature'],
    ])('shows none of the text of %s', async (_, failure, code) => {
      const w = await twoPhones();
      vi.spyOn(Words, 'open').mockRejectedValueOnce(failure('abandon'));
      const r = await restoreOn(w.net, w.fresh).open();
      await r.give(w.words);
      await r.page.sees('Restoring didn’t work. Try again.');
      expect(r.page.text()).toContain(code);
      expect(r.page.text()).not.toContain('abandon');
    });

    it('writes the words to no storage, address or console', async () => {
      const said: unknown[] = [];
      for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const)
        vi.spyOn(console, name).mockImplementation((...args) => void said.push(...args));
      const written = vi.spyOn(Storage.prototype, 'setItem');
      const r = await tried();
      await r.page.press('I still have it');
      await r.page.sees('Welcome back');
      const trace = [window.location.href, document.cookie, JSON.stringify(written.mock.calls), said.join(' ')].join(' ');
      expect(trace).not.toContain(r.words.join(' '));
      expect(r.words.filter((word) => new RegExp(`\\b${word}\\b`).test(JSON.stringify(written.mock.calls)))).toEqual([]);
      vi.restoreAllMocks();
    });
  });

  describe('the time limit', () => {
    const MINUTE = 60_000;
    /** The page is out of sight, or back. */
    const hide = (hidden: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    beforeEach(
      () => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true }),
    );
    afterEach(() => {
      hide(false);
      vi.useRealTimers();
    });
    /** Every buffer that a flow of the words closed, to see that it is wiped. */
    const watched = () => vi.spyOn(Words, 'open');
    const entropyOf = (open: ReturnType<typeof watched>) => open.mock.calls[0][1];

    async function asked() {
      const w = await twoPhones();
      const open = watched();
      const r = await restoreOn(w.net, w.fresh).open();
      await r.give(w.words);
      await r.page.sees('Where is your old phone?');
      expect(entropyOf(open).some((b) => b !== 0)).toBe(true);
      return { ...w, ...r, entropy: entropyOf(open) };
    }

    it('wipes the words after ten minutes, and goes back to the start', async () => {
      const w = await asked();
      await vi.advanceTimersByTimeAsync(9 * MINUTE);
      expect(w.page.text()).toContain('Where is your old phone?');
      await vi.advanceTimersByTimeAsync(MINUTE + 1000);
      await w.page.sees('Time ran out, so your recovery phrase was cleared.');
      expect(w.entropy.every((b) => b === 0)).toBe(true);
      expect(w.held()).toEqual(Array(12).fill(''));
      expect(w.fresh.saved()).toBeUndefined();
      // The start works again, with a new limit.
      await w.give(w.words);
      await w.page.press('I still have it');
      await w.page.sees('Welcome back');
    });

    it('wipes them when the page was out of sight for two minutes, not for a short look away', async () => {
      const w = await asked();
      hide(true);
      await vi.advanceTimersByTimeAsync(MINUTE);
      hide(false);
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(w.page.text()).toContain('Where is your old phone?');
      hide(true);
      await vi.advanceTimersByTimeAsync(2 * MINUTE + 1000);
      expect(w.entropy.every((b) => b === 0)).toBe(true);
      expect(w.page.text()).toContain('Time ran out');
    });

    it('wipes them at once when a phone wakes up whose timers slept', async () => {
      const w = await asked();
      hide(true);
      vi.setSystemTime(Date.now() + 60 * MINUTE);
      hide(false);
      await w.page.sees('Time ran out');
      expect(w.entropy.every((b) => b === 0)).toBe(true);
    });

    it('wipes them when the person leaves the page', async () => {
      const w = await asked();
      window.dispatchEvent(new Event('pagehide'));
      await w.page.sees('Time ran out');
      expect(w.entropy.every((b) => b === 0)).toBe(true);
    });

    it('empties the fields of words that were typed and not sent', async () => {
      const w = await twoPhones();
      const r = await restoreOn(w.net, w.fresh).open();
      const inputs = r.inputs();
      r.type(0, w.words.slice(0, 5).join(' '));
      await vi.advanceTimersByTimeAsync(10 * MINUTE + 1000);
      expect(inputs.map((input) => input.value)).toEqual(Array(12).fill(''));
      expect(r.page.text()).toContain('Time ran out');
    });

    it('empties words that stayed after a try, when the page is left', async () => {
      const w = await twoPhones();
      const r = await restoreOn(w.net, w.fresh).open();
      await r.give(masterWords(new Uint8Array(16).fill(77)));
      await r.page.sees('No ID uses this recovery phrase.');
      window.dispatchEvent(new Event('pagehide'));
      expect(r.held()).toEqual(Array(12).fill(''));
    });

    it('keeps the first deadline however often the person tries again', async () => {
      const w = await twoPhones();
      const r = await restoreOn(w.net, w.fresh).open();
      await r.give(masterWords(new Uint8Array(16).fill(77)));
      await r.page.sees('No ID uses this recovery phrase.');
      for (const wait of [8, 1]) {
        await vi.advanceTimersByTimeAsync(wait * MINUTE);
        await r.page.press('Restore my ID');
        await r.page.sees('No ID uses this recovery phrase.');
      }
      expect(r.held().filter(Boolean)).toHaveLength(12);
      await vi.advanceTimersByTimeAsync(MINUTE + 1000);
      expect(r.held()).toEqual(Array(12).fill(''));
      expect(r.page.text()).toContain('Time ran out');
    });

    it('counts the time out of sight from before a failed try ended', async () => {
      const w = await twoPhones();
      let fail = () => undefined as void;
      vi.spyOn(w.net.store, 'keyOwner').mockImplementationOnce(
        () => new Promise((_, reject) => (fail = () => reject(new TypeError('Load failed')))),
      );
      const r = await restoreOn(w.net, w.fresh).open();
      await r.give(w.words);
      await r.page.sees('Looking for your ID');
      await vi.waitFor(() => expect(w.net.store.keyOwner).toHaveBeenCalled());
      hide(true);
      await vi.advanceTimersByTimeAsync(1.5 * MINUTE);
      fail();
      await r.page.sees('Coasys didn’t answer.');
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(r.held()).toEqual(Array(12).fill(''));
    });

    it('does not cut a key change off: it ends, and then the words go', async () => {
      const w = await asked();
      await w.page.press('Lock it out');
      await w.page.sees('What do you still have?');
      const append = w.net.store.appendEvents.bind(w.net.store);
      let release = () => undefined as void;
      vi.spyOn(w.net.store, 'appendEvents').mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => (release = resolve));
        await append(...args);
      });
      await vi.advanceTimersByTimeAsync(10 * MINUTE - 5000);
      await w.page.press('Lock out the rest');
      await w.page.sees('Replacing your master key');
      await vi.waitFor(() => expect(w.fresh.waiting()).toBeDefined());
      await vi.advanceTimersByTimeAsync(10_000);
      expect(w.page.text()).toContain('Replacing your master key');
      release();
      await w.page.sees('Old phone locked out');
      expect(masters(w.net, w.old.scid)).toBe(2);
      await vi.waitFor(() => expect(w.entropy.every((b) => b === 0)).toBe(true));
    });
  });

  it('splits words on any white space', () => {
    expect(wordsOf(' A  b\nC\t d ')).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('a saved key log', () => {
  it('is saved from the person’s page, verifies, and does not when one letter of it changed', async () => {
    const { net, old } = await twoPhones();
    const saved: string[] = [];
    const root = document.createElement('div');
    await runMePage({
      ...mePage(net, old, new Stage(root)),
      download: (name, text) => {
        expect(name).toBe(`coasys-key-log-${old.scid}.json`);
        saved.push(text);
      },
    });
    const page = person(root);
    await page.open('Save my key log');
    await page.press('Save the file');
    await page.sees('Check your file');
    const [text] = saved;
    expect(await checkFile(text, old.scid, net.store.storeKey)).toMatchObject({ lines: 3, storeTrusted: true });
    // It says nothing that the store does not tell everyone.
    expect(text).not.toContain('Garden');

    const changed = text.replace('"seq":1', '"seq":7');
    expect(changed).not.toBe(text);
    await expect(checkFile(changed, old.scid, net.store.storeKey)).rejects.toThrow('changed or damaged');
    await expect(checkFile(text, 'QmSomebodyElse', net.store.storeKey)).rejects.toThrow('another ID');
    await expect(checkFile('{}', old.scid, net.store.storeKey)).rejects.toThrow('isn’t a key log');
  });
});
