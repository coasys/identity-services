import { liveKeys, removeKey } from '../browsers';
import { eraseIdentity, heldId, type Kept } from '../erase';
import { LIST_WAIT_MS, within } from '../hosts';
import {
  actions,
  button,
  caution,
  choices,
  linkTo,
  paragraph,
  problem,
  quiet,
  reasonOf,
  type Stage,
} from '../look/parts';
import type { PhoneRecord } from '../record';
import type { ServerName } from '../restoreProblem';
import type { StoreClient } from '../store';
import { showUnlinked } from './link';

export interface RemoveDeps extends Kept {
  stage: Stage;
  store: StoreClient;
  record: Pick<PhoneRecord, 'ownKey'>;
  /** The way back: the person keeps the ID. */
  onKeep: () => void;
  /** Told once it is erased, for the other tabs. */
  onRemoved: () => void;
  /** The store does not know this ID: nothing to ask and nothing to end there, so it is erased at once. */
  unknown?: boolean;
}

/** The title for an ID the store does not know, in the restore screen's words for the server (`noId`). */
export const unknownTitle = (server: ServerName): string => `This ID isn’t on the ${server} server`;

/** Whether the store knows `scid`. A store that can't be reached counts as knowing it: nothing is known against it. */
export async function storeKnows(store: StoreClient, scid: string): Promise<boolean> {
  return Boolean(await within(LIST_WAIT_MS, store.events(scid)).catch(() => []));
}

/**
 * The screen for an ID that this browser holds and the store of `server` does not know. `main` is the way out: it
 * removes the ID from this browser, which then leads on to making a new one. A test server that was cleaned is the
 * usual cause, which the restore screen names the same way.
 */
export function showUnknownId(stage: Stage, server: ServerName, main: HTMLElement): void {
  stage.show(
    unknownTitle(server),
    paragraph(
      server === 'live'
        ? 'It’s still on this device, but the live server doesn’t have it.'
        : 'It’s still on this device. It may have been removed when the test server was cleaned.',
    ),
    paragraph('Remove it here and make a new one.'),
    actions(main),
  );
}

/** How long the store may take to end this browser's own entry. Without it the removal goes on. */
const REVOKE_MS = 8_000;

/** What became of this browser's entry in the person's list. */
type Entry = 'ended' | 'left' | 'none';

/**
 * Takes the person's ID out of this browser. The ID itself lives on: nothing is erased at the store. It takes two
 * steps, because the 12 words may be the only way back: what it means, then a yes to having the words.
 */
export async function runRemove(deps: RemoveDeps): Promise<void> {
  const { stage, vault, store, record } = deps;
  const scid = await heldId(deps);
  if (!scid) return window.location.assign('/');
  const phone = !!(await vault.load()) || !!(await vault.next());

  const meaning = (): void =>
    stage.show(
      'Remove this ID from this phone?',
      paragraph('This removes your ID from this browser. Your ID itself isn’t deleted.'),
      caution('If no other device has your master key, you need your recovery phrase to restore your ID.'),
      actions(button('Continue', confirm, 'danger'), button('Keep it', deps.onKeep)),
    );

  const confirm = async (error?: string): Promise<void> => {
    const own = (await vault.load()) && (await record.ownKey());
    const sure = choices('checkbox', 'Before you continue', [
      { value: 'words', title: 'I have my recovery phrase, or I don’t need this ID anymore' },
      ...(own ? [{ value: 'entry', title: 'Take this phone off my list of devices too', chosen: true }] : []),
    ]);
    const go = async (): Promise<void> => {
      const said = sure.chosen();
      if (!said.includes('words'))
        return confirm('Tick the first box to continue. Without your recovery phrase, you could lose this ID.');
      stage.wait('Removing');
      await erase(own ? (said.includes('entry') ? await endEntry(own) : 'left') : 'none');
    };
    stage.show(
      'Do you have your recovery phrase?',
      quiet('It can’t be shown again or replaced.'),
      ...(error ? [problem(error)] : []),
      sure.element,
      actions(button('Remove this ID', go, 'danger'), button('Keep it', deps.onKeep)),
    );
  };

  /** Ends this browser's own entry in the key log, while the key that can is still here. It may fail: offline, say. */
  const endEntry = async (sign: string): Promise<Entry> => {
    try {
      const entry = (await within(REVOKE_MS, liveKeys(store, scid))).find((key) => key.sign === sign);
      if (!entry) return 'none';
      await within(REVOKE_MS, removeKey({ vault, store }, scid, entry.id));
      return 'ended';
    } catch {
      return 'left';
    }
  };

  const erase = async (entry: Entry): Promise<void> => {
    try {
      await eraseIdentity(deps, scid);
    } catch (failure) {
      stage.show(
        'Couldn’t remove it',
        problem(reasonOf(failure)),
        actions(
          button('Try again', () => erase(entry), 'main'),
          button('Back', deps.onKeep),
        ),
      );
      return;
    }
    deps.onRemoved();
    if (!phone) return showUnlinked(stage, () => window.location.assign('/link'));
    stage.show(
      'Removed from this phone',
      ...(entry === 'left'
        ? [caution('This phone stays in your devices until you remove it on another device with your master key.')]
        : []),
      actions(linkTo('Create an ID', '/create', 'main'), linkTo('I already have one', '/restore')),
    );
  };

  if (deps.unknown) {
    stage.wait('Removing');
    return erase('none');
  }
  if (phone) return meaning();
  stage.show(
    'Remove your ID from this browser?',
    paragraph('This browser can no longer sign in as you.'),
    actions(
      button('Remove it', () => erase('left'), 'danger'),
      button('Keep it', deps.onKeep),
    ),
  );
}
