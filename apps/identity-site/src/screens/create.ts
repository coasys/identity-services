import { createLog, masterWords, newMaster, recoveryKey } from '@coasys/identity-wasm';

import type { BrowserKeyVault } from '../browserKey';
import { heldId } from '../erase';
import { LIST_WAIT_MS, within } from '../hosts';
import {
  actions,
  button,
  type ButtonKind,
  linkTo,
  node,
  paragraph,
  problem,
  quiet,
  reasonOf,
  type Stage,
  status,
  step,
} from '../look/parts';
import { paintStrand } from '../look/strand';
import { type MasterVault, sealMaster } from '../masterVault';
import { PaperCheck } from '../paper';
import { MAX_SOLVE_BITS, type Pow, solvePow } from '../pow';
import type { PhoneRecord } from '../record';
import { type StoreClient, StoreRefused } from '../store';
import { ready } from '../wasm';
import { storeKnows } from './remove';
import { DIFFERENT, REMOVE } from './resume';

/** What a person came for before they had an ID here: the last screen of a flow leads back to it. */
export interface GoOn {
  /** The button's text. */
  text: string;
  go: () => void;
}

export interface CreateDeps {
  stage: Stage;
  vault: MasterVault;
  /** A browser that is linked already has an identity too. */
  linked: Pick<BrowserKeyVault, 'load'>;
  store: StoreClient;
  /** Finds the proof that a new log needs, for the store's `bits`; `onProgress` gets 0 to 1. Default: `solvePow`. */
  solve?: (scid: string, bits: number, onProgress: (fraction: number) => void) => Promise<Pow>;
  /** The person's list of devices, which starts with this browser. */
  record: Pick<PhoneRecord, 'begin'>;
  /** Which places of the paper are asked for, out of these (0 is the first); random by default. */
  pickPlaces?: (from: number[]) => number[];
  goOn?: GoOn;
  /** The way to `/restore`, for a person who has an ID; the default is a link to it. */
  onRestore?: () => void;
}

/**
 * The create page. The words are shown once and checked. Then the page finds the proof of work that the store
 * wants for a new log, and sends event #0 with it. The derived master key is sealed in this browser after that.
 * The list of devices comes last, because it can wait. The 16 bytes behind the words are zeroed as soon as the
 * person's paper is checked; the page keeps nothing but the derived key until it is sealed.
 */
export async function runCreate(deps: CreateDeps): Promise<void> {
  const { stage, vault, store, record } = deps;
  const solve = deps.solve ?? ((scid, bits, onProgress) => solvePow(scid, bits, { onProgress }));
  await ready();

  /** One browser holds one identity: the way is to it, or to its removal. */
  const already = async (): Promise<boolean> => {
    const scid = await heldId({ vault, linked: deps.linked });
    if (!scid) return false;
    // `/me` says that the store does not know it, and removes it on a press.
    if (!(await storeKnows(store, scid))) {
      window.location.replace('/me');
      return true;
    }
    stage.show('You already have an ID here', actions(linkTo('Open it', '/me', 'main'), linkTo(DIFFERENT, REMOVE)));
    return true;
  };
  if (await already()) return;

  // Made now. Nobody sees the words, and nothing is published, before the paper is checked.
  const made = newMaster() as { entropy: Uint8Array };
  const words = masterWords(made.entropy);
  // Public: with it the words can open the list later.
  const recovery = recoveryKey(made.entropy);
  const log = createLog(made.entropy) as {
    scid: string;
    did: string;
    events: unknown[];
    master: { index: number; secret: Uint8Array };
  };
  /** The person left, or got another ID: nothing of this one is kept, and nothing of it may be sealed. */
  let over = false;
  const wipe = (): void => {
    over = true;
    made.entropy.fill(0);
    log.master.secret.fill(0);
    words.fill('');
    window.removeEventListener('pagehide', wipe);
  };
  // A page the browser keeps for the Back button starts again.
  window.addEventListener('pagehide', wipe);
  window.addEventListener('pageshow', (event) => over && event.persisted && window.location.reload());
  /** Every way to `/restore` from here. */
  const toRestore = (text: string, kind: ButtonKind): HTMLElement =>
    button(
      text,
      () => {
        wipe();
        if (deps.onRestore) deps.onRestore();
        else window.location.assign('/restore');
      },
      kind,
    );

  const showWords = (): void => {
    const list = node('ol', '', 'words');
    list.append(...words.map((word) => node('li', word)));
    stage.show(
      'Write down your recovery phrase',
      step(1, 2, 'your recovery phrase'),
      paragraph('Write these words on paper, in order. You need them to restore your ID if you lose this phone. They’re shown only once.'),
      list,
      quiet('Keep them secret. Don’t take a screenshot or send them to anyone.'),
      actions(button('I wrote them down', showCheck, 'main'), toRestore('I already have an ID', 'txt')),
    );
  };

  const paper = new PaperCheck(words, deps.pickPlaces);
  /** Three places of the paper: only it says which of the offered words stands there. */
  const showCheck = (error?: string): void => {
    const picked = new Map<number, string>();
    const groups = paper.ask().map(({ place, offered }) => {
      const group = node('div', '', 'pick');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', `Word ${place + 1}`);
      const options = node('div');
      for (const word of offered) {
        const option = node('button', word);
        option.type = 'button';
        option.setAttribute('aria-pressed', 'false');
        option.addEventListener('click', () => {
          picked.set(place, word);
          for (const each of options.children) each.setAttribute('aria-pressed', String(each === option));
        });
        options.append(option);
      }
      group.append(node('b', `Word ${place + 1}`), options);
      return group;
    });
    const check = async (): Promise<void> => {
      if (!paper.right(picked)) {
        return showCheck('Some words don’t match. Check your paper and try again.');
      }
      // The paper is right: from here on the words are gone from the page.
      made.entropy.fill(0);
      words.fill('');
      await publish();
    };
    stage.show(
      'Confirm your recovery phrase',
      step(1, 2, 'your recovery phrase'),
      paragraph('Choose the right word for each number.'),
      ...(error ? [problem(error)] : []),
      ...groups,
      actions(
        button('Done', check, 'main'),
        button('Show the phrase again', showWords, 'txt'),
      ),
    );
  };

  /**
   * The proof for this log and the bits it was found for: kept for Try again after a lost network. `null`: the
   * store asks for more than the page solves, so event #0 goes without one.
   */
  let proof: Pow | null | undefined;
  const publish = async (): Promise<void> => {
    // Another tab may have got one meanwhile: a second ID could not be kept here.
    if (await already()) return wipe();
    try {
      if (proof === undefined) {
        const bar = node('progress');
        bar.max = 100;
        bar.value = 0;
        bar.setAttribute('aria-label', 'Progress');
        stage.show('Setting up your ID', status('This takes a moment. Keep this page open.'), bar);
        const bits = await store.powBits();
        proof =
          bits > MAX_SOLVE_BITS
            ? null
            : await solve(log.scid, bits, (fraction) => (bar.value = Math.round(fraction * 100)));
      }
      // The solve takes seconds: check again right before event #0 goes out.
      if (over) return;
      if (await already()) return wipe();
      stage.wait('Creating your ID');
      await store.appendEvents(log.scid, log.events, proof ?? undefined);
    } catch (failure) {
      let reason = reasonOf(failure);
      if (failure instanceof StoreRefused) {
        // A proof that the store did not take is made again: its work size may have changed.
        if (failure.error === 'pow' || failure.error === 'pow-required') proof = undefined;
        if (failure.error === 'vouch-required' || failure.error === 'vouch') {
          reason = 'Creating an ID isn’t open right now. Try again later.';
        }
      }
      stage.show('Couldn’t create your ID', problem(reason), actions(button('Try again', publish, 'main')));
      return;
    }
    try {
      if (over) throw new Error('the page was left');
      await sealMaster(vault, log.scid, log.master);
    } catch {
      stage.show(
        'Your ID exists, but not here',
        problem('This browser couldn’t save your ID.'),
        actions(linkTo('Restore my ID', '/restore', 'main')),
      );
      return;
    }
    window.removeEventListener('pagehide', wipe);
    // The identity stands without the list. What fails here is done on the next visit.
    const listed = await within(LIST_WAIT_MS, record.begin(recovery)).then(
      () => true,
      () => false,
    );
    const first = firstLine();
    stage.show(
      'Your ID is ready',
      step(2, 2, 'done'),
      first,
      quiet('If this browser’s data is cleared, restore your ID with your recovery phrase.'),
      ...(listed ? [] : [paragraph('Your list of devices isn’t saved yet. It’s saved on your next visit.')]),
      actions(deps.goOn ? button(deps.goOn.text, deps.goOn.go, 'main') : linkTo('See my ID', '/me', 'main')),
    );
    paintStrand(first, [{ kind: 'start' }]);
  };

  showWords();
}

function firstLine(): HTMLOListElement {
  const list = node('ol', '', 'strand');
  const line = node('div', '', 'line');
  line.append(node('strong', 'You created your ID'), node('span', 'on this phone, today'));
  const item = node('li');
  item.append(line);
  list.append(item);
  return list;
}
