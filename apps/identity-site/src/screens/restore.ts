import { masterEntropyFromWords } from '@coasys/identity-wasm';

import { shownAddress } from '../hosts';
import {
  actions,
  bold,
  button,
  caution,
  choices,
  form,
  items,
  linkTo,
  node,
  paragraph,
  problem,
  quiet,
  type Stage,
  why,
} from '../look/parts';
import { type Listed, RecordClosed, type RecordHost, shownName } from '../record';
import { NO_ID, type Problem, problemOf, storeSilent, WRONG_TOGETHER } from '../restoreProblem';
import { ChangeRefused, type KnownDevice, NotKept, shareMaster, Words, type WordsDeps } from '../rotation';
import { TimeLimit, TimeUp } from '../timeLimit';
import { ready } from '../wasm';
import { wordFields } from '../wordFields';
import type { GoOn } from './create';

/** Why the person gives their 12 words: `list` opens the list of devices, `change` changes the key. */
export type RestoreFor = 'restore' | 'list' | 'change';

export interface RestoreDeps extends WordsDeps {
  stage: Stage;
  wants?: RestoreFor;
  goOn?: GoOn;
}

/**
 * Reading and sealing the list again is a few calls to the store, each with a time limit of its own (`StoreClient`).
 * After this long the page says that it takes longer, and still waits for the end: the write goes on under the lock
 * of every tab whatever the page shows, so the list may well be saved, and the next step would only wait for that lock.
 */
export const LIST_SLOW_MS = 30_000;

/** The words as the wasm wants them: lower case, split on any white space. */
export const wordsOf = (text: string): string[] => text.trim().toLowerCase().split(/\s+/).filter(Boolean);

const TITLES: Record<RestoreFor, string> = {
  restore: 'Enter your recovery phrase',
  list: 'Open your list of devices',
  change: 'Replace your master key',
};

/**
 * The restore page: the 12 words find the identity and prove it. Then the person says what happened to the old
 * phone. Lost: they pick what stays, and the master key changes, which locks out the rest. Still there: the
 * current key is put in this browser and the log does not change. Either way the words also open the list of
 * devices. They are in memory while the person decides, and wiped at every end.
 */
export async function runRestore(deps: RestoreDeps): Promise<void> {
  const { stage, vault } = deps;
  const wants = deps.wants ?? 'restore';
  await ready();

  /** Runs from the first letter of the words until they are wiped. A try that fails does not start it again. */
  let limit: TimeLimit | undefined;

  /**
   * Shows a screen and waits for one of its buttons, or throws `TimeUp`. The limit ends questions only: a step that is
   * running, such as the change of the key, goes on to its end, which each of its calls to the store limits.
   */
  const ask = <T>(screen: (answer: (value: T) => void) => void) =>
    new Promise<T>((resolve, reject) => {
      limit?.then(() => reject(new TimeUp()));
      if (!limit?.over) screen(resolve);
    }).finally(() => limit?.then(() => undefined));

  /** The time limit: the fields are emptied, and what they became is wiped. */
  const expire = (): void => {
    fields.clear();
    askWords({ text: new TimeUp().message });
  };
  const arm = (): void => {
    limit ??= new TimeLimit();
    limit.then(expire);
  };

  /** Says why it did not work, above the button, where the person pressed it. */
  const say = (why?: Problem): void => {
    said.replaceChildren(...(why ? [problem(why.text), ...codeOf(why)] : []));
    // Not while somebody types: then there is nothing to show, and the page must stay where it is.
    if (why) said.scrollIntoView?.({ block: 'nearest' });
  };

  const fields = wordFields({
    onChange: () => {
      say();
      arm();
    },
    onSend: () => sheet.requestSubmit(),
  });
  const said = node('div');
  const clear = button(
    'Clear all',
    () => {
      fields.clear();
      say();
    },
    'txt',
  );
  const sheet = form(wants === 'restore' ? 'Restore my ID' : 'Continue', () => take(), fields.element, said);
  // Below the button that sends: a thumb on the way there must not empty the fields.
  sheet.querySelector('.acts')!.append(clear);

  /** The fields, with what they hold, and why the last try did not work. */
  const askWords = (why?: Problem): void => {
    if (fields.words().some(Boolean)) arm();
    else {
      limit?.stop();
      limit = undefined;
    }
    stage.show(
      TITLES[wants],
      paragraph('Enter the 12 words from your paper, in order.'),
      sheet,
      caution('Enter it only on your own phone. We never ask for it in a message.'),
    );
    say(why);
  };

  /** Gives up: nothing of the phrase stays. */
  const startAgain = (): void => {
    fields.clear();
    askWords();
  };

  const take = async (): Promise<void> => {
    const unfinished = fields.unfinished();
    if (unfinished) return say({ text: unfinished });
    let entropy: Uint8Array;
    try {
      // Every word is one of the list, so only the checksum can fail.
      entropy = masterEntropyFromWords(fields.words());
    } catch {
      return say(WRONG_TOGETHER);
    }
    // From here on the limit wipes what the words became.
    limit ??= new TimeLimit();
    limit.then(() => undefined);
    stage.wait('Looking for your ID');
    let words: Words | undefined;
    let why: Problem | undefined;
    try {
      words = await Words.open(deps, entropy);
      if (words) await decide(words);
      else why = NO_ID;
    } catch (failure) {
      why = failure instanceof TimeUp ? { text: failure.message } : problemOf(failure);
    } finally {
      words?.close();
    }
    if (limit?.over) fields.clear();
    // With a reason the words stay, and so does the time they have.
    if (why) askWords(why);
    else limit?.stop();
  };

  const decide = async (words: Words): Promise<void> => {
    const here = await vault.load().catch((failure: unknown) => {
      throw new NotKept(failure);
    });
    if (here && here.scid !== words.scid && !(await replaces())) return startAgain();
    if (wants === 'change') return change(words, false);
    if (wants === 'list' && here?.scid === words.scid) return keep(words);
    if (await isLost()) return change(words, true);
    return keep(words);
  };

  const replaces = () =>
    ask<boolean>((answer) =>
      stage.show(
        'This browser holds another ID',
        caution('It will be replaced. You need that ID’s recovery phrase to restore it.'),
        actions(
          button('Replace it', () => answer(true), 'danger'),
          button('Stop', () => answer(false)),
        ),
      ),
    );

  const isLost = () =>
    ask<boolean>((answer) =>
      stage.show(
        'Where is your old phone?',
        paragraph('It can still do everything in your name.'),
        actions(
          button('Lock it out', () => answer(true), 'main'),
          button('I still have it', () => answer(false)),
        ),
        quiet('Lock it out if it’s lost or stolen. If you still have it, both keep working. If you removed your ID from it yourself, there’s nothing to lock out.'),
      ),
    );

  // ---- Restore only.

  const keep = async (words: Words): Promise<void> => {
    stage.wait('Restoring your ID');
    try {
      await words.keep();
    } catch (failure) {
      // Keeping reads the log first: what the store or the core says is not about this browser.
      if (storeSilent(failure) || (failure as { reason?: string } | null)?.reason) throw failure;
      throw new NotKept(failure);
    }
    await finish(words, 'Welcome back', []);
  };

  // ---- Lock out what the person does not pick.

  const change = async (words: Words, lost: boolean): Promise<void> => {
    const who = lost ? 'the lost phone' : 'the old key';
    let kept: string[] = [];
    let note: string | undefined;
    for (;;) {
      const own = await words.ownKeyId();
      const known = words.devices.filter((device) => device.keyId !== own);
      const picked = known.length || note ? await whatStays(known, kept, lost, note) : [];
      const choice = {
        keep: [...picked, ...(own ? [own] : [])],
        revoke: known.map((device) => device.keyId).filter((id) => !picked.includes(id)),
      };
      const before = words.listed;
      stage.show(
        'Replacing your master key',
        paragraph('Keep this page open.'),
        caution(bold(`Until this is done, ${who} can still do everything in your name.`)),
      );
      try {
        await words.change(choice);
      } catch (failure) {
        const { reason } = failure as { reason?: string };
        if (reason !== 'NewDevices') {
          if (await again(failure, who)) {
            await words.look();
            continue;
          }
          return startAgain();
        }
        await words.look();
        kept = picked;
        note = 'A device was added while you were choosing. If it isn’t yours, leave it unticked.';
        continue;
      }
      return finish(
        words,
        lost ? 'Old phone locked out' : 'Master key replaced',
        changed(choice.revoke.length),
        {
          hosts: before?.hosts.filter((host) => choice.keep.includes(host.keyId)) ?? [],
          // The lost phone could write the list, too.
          doubted: before?.writer !== undefined && !choice.keep.includes(before.writer),
        },
      );
    }
  };

  const again = (failure: unknown, who: string) =>
    ask<boolean>((answer) =>
      stage.show(
        'Master key not replaced yet',
        problem(problemOf(failure).text),
        ...codeOf(problemOf(failure)),
        ...(failure instanceof ChangeRefused ? [] : [caution(`Until this is done, ${who} can still do everything in your name.`)]),
        actions(
          button('Try again', () => answer(true), 'main'),
          button('Stop', () => answer(false), 'txt'),
        ),
      ),
    );

  const whatStays = (known: KnownDevice[], kept: string[], lost: boolean, note?: string) =>
    ask<string[]>((answer) => {
      const list = choices(
        'checkbox',
        'Your devices',
        known.map((device) => ({
          value: device.keyId,
          title: nameOf(device),
          details: [detailOf(device)],
          chosen: kept.includes(device.keyId),
        })),
      );
      stage.show(
        'What do you still have?',
        paragraph('Tick what you have. Everything else is locked out.'),
        ...(note ? [problem(note)] : []),
        list.element,
        ...(lost ? [caution(bold('Leave the lost phone unticked.'), ' It can do everything in your name until you finish.')] : []),
        actions(button('Lock out the rest', () => answer(list.chosen()), 'main')),
      );
    });

  const changed = (out: number): HTMLElement[] => [
    paragraph(
      out
        ? `${out === 1 ? 'One device is' : `${out} devices are`} locked out. Your recovery phrase stays the same.`
        : 'Only this browser has the new master key. Your recovery phrase stays the same.',
    ),
    why('Apps there can take several minutes to sign out.'),
  ];

  // ---- The end of both.

  const finish = async (
    words: Words,
    title: string,
    said: HTMLElement[],
    check?: { hosts: RecordHost[]; doubted: boolean },
  ): Promise<void> => {
    stage.wait('Opening your list of devices');
    let trouble: unknown;
    let listed: Listed | undefined;
    for (let startOver = false; ;) {
      const slow = setTimeout(
        () => stage.wait('Opening your list of devices', 'This is taking longer than usual. Keep this page open.'),
        LIST_SLOW_MS,
      );
      try {
        listed = await words.saveList(startOver);
        trouble = undefined;
      } catch (failure) {
        trouble = failure;
        if (failure instanceof RecordClosed && !startOver && (await emptyList().catch(() => false))) {
          startOver = true;
          stage.wait('Starting a new list');
          continue;
        }
      } finally {
        clearTimeout(slow);
      }
      break;
    }
    // The new key for the apps that kept the old one. It needs no words, and a failure there changes nothing else.
    if (listed) void shareMaster(deps, words.scid, listed);
    fields.clear();
    const hosts = check?.hosts ?? [];
    stage.show(
      title,
      ...said,
      ...(hosts.length
        ? [
            node('h2', 'Check these addresses'),
            check?.doubted
              ? caution('A device you locked out wrote this list last. It could have changed an address.')
              : paragraph('Your devices sign in there.'),
            items(
              ...hosts.map(({ name, url }) => ({
                icon: 'server' as const,
                counts: true,
                title: shownName(name),
                details: [shownAddress(url)],
              })),
            ),
          ]
        : []),
      ...(trouble ? [problem('Your list of devices didn’t open. Enter your recovery phrase again to retry.')] : []),
      actions(
        ...(trouble ? [button('Enter recovery phrase', () => startAgain())] : []),
        deps.goOn ? button(deps.goOn.text, deps.goOn.go, 'main') : linkTo('See my ID', '/me', 'main'),
      ),
    );
  };

  const emptyList = () =>
    ask<boolean>((answer) =>
      stage.show(
        'Your list doesn’t open',
        paragraph('Your recovery phrase can’t open the names and addresses of your devices.'),
        caution('In a new list all names and addresses are lost. Your devices stay.'),
        actions(
          button('Start a new list', () => answer(true), 'danger'),
          button('Leave it for now', () => answer(false)),
        ),
      ),
    );

  askWords();
}

const codeOf = ({ code }: Problem): HTMLElement[] =>
  code ? [quiet('If you ask for help, give this code: ', node('span', code, 'fault-code'))] : [];

const KINDS: Record<KnownDevice['life'], string> = {
  device: 'An app or a host',
  'sign-in': 'A browser',
  bot: 'A bot',
};
const nameOf = (device: KnownDevice): string =>
  shownName(device.name ?? '') || `${KINDS[device.life]} (${device.keyId})`;
const detailOf = (device: KnownDevice): string => `${KINDS[device.life]}, line ${device.added} of your log`;
