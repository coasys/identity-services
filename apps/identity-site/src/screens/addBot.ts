import { type BotClaim, type BotLink, type BotLinkDeps, openBotLink } from '../botLink';
import { LIST_WAIT_MS, SAVE_WAIT_MS, within } from '../hosts';
import {
  actions,
  bold,
  button,
  caution,
  field,
  form,
  node,
  paragraph,
  problem,
  quiet,
  reasonOf,
  type Stage,
  status,
} from '../look/parts';
import type { MasterVault } from '../masterVault';
import { type PhoneRecord, shownName } from '../record';
import type { StoreClient } from '../store';

export interface AddBotDeps {
  stage: Stage;
  vault: MasterVault;
  store: StoreClient;
  /** The person's list of devices, where the bot gets its name. */
  record: Pick<PhoneRecord, 'sync' | 'note' | 'noteLog'>;
  /** Back to the person's own page. */
  onDone: () => void;
  now?: () => number;
  sleep?: BotLinkDeps['sleep'];
  /** Puts the link on the clipboard; false when the browser does not let it. */
  copy?: (link: string) => Promise<boolean>;
  /** Opens the phone's share sheet. Absent where the browser has none. */
  share?: (link: string) => Promise<void>;
}
/** What a page may put in the place of the browser's own. */
export type AddBotOver = Pick<AddBotDeps, 'now' | 'sleep' | 'copy' | 'share'>;

const TITLE = 'Add a bot';
const WAITING = 'Waiting for your bot…';

/** Why no bot was added, by the name the core or `botLink.ts` gives it. */
const reasons: Record<string, string> = {
  Expired: 'The link has expired.',
  Gone: 'The link no longer works.',
  TooLate: 'That took too long. The link has expired.',
  // As the core calls a claim whose signature does not cover it.
  cosig: 'The answer to this link isn’t right. Make a new link.',
  NotMaster: 'This phone has an old master key. Restore your ID with your recovery phrase.',
};
const whyNot = (failure: unknown): string =>
  reasons[(failure as { reason?: string } | null)?.reason ?? ''] ??
  // Whatever else the core refuses is an answer that is no claim, and its words are for a log.
  (failure instanceof Error ? reasonOf(failure) : reasons.cosig);

/** The clipboard needs a page the browser trusts; the old way needs only the press. */
async function copyText(text: string, input: HTMLInputElement | HTMLTextAreaElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    input.select();
    return document.execCommand('copy');
  }
}

/** Absent in Android's WebView and in some browsers. */
const shareSheet = (): AddBotDeps['share'] =>
  typeof navigator.share === 'function' ? (link) => navigator.share({ text: link }) : undefined;

const clock = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/**
 * "Add a bot" on `/me` of the phone, which holds the master key: a one-time link for the bot, the code to compare, and
 * the yes. The person's yes is the only way in, and it adds a bot, never a device (`botLink.ts`). The link is on one
 * screen and nowhere else.
 */
export function runAddBot(deps: AddBotDeps): void {
  const { stage, vault, store, record, onDone } = deps;
  const now = deps.now ?? Date.now;
  const back = () => button('Back', onDone);

  const make = async (): Promise<void> => {
    stage.wait('Making the link');
    let bot: BotLink;
    // What an earlier visit left undone goes first: it may add this browser's own key to the log.
    await within(SAVE_WAIT_MS, record.sync()).catch(() => undefined);
    try {
      bot = await openBotLink({ vault, store, now, sleep: deps.sleep });
    } catch (failure) {
      stage.show(
        'Couldn’t make a link',
        problem(failure instanceof Error ? 'Check your connection and try again.' : whyNot(failure)),
        actions(button('Try again', make, 'main'), back()),
      );
      return;
    }
    await give(bot);
  };

  const give = async (bot: BotLink): Promise<void> => {
    const stop = new AbortController();
    const shown = field('Link for your bot', { multiline: true, value: bot.link });
    shown.input.readOnly = true;
    shown.input.classList.add('link');
    const said = status('');
    const copy = async (): Promise<void> => {
      const done = await (deps.copy ?? ((link) => copyText(link, shown.input)))(bot.link);
      said.textContent = done ? 'Copied. Send it to your bot.' : 'Press and hold the link to copy it.';
    };
    const share = deps.share ?? shareSheet();
    // A share sheet that the person closed is no failure.
    const shareLink = () =>
      share!(bot.link).catch((failure: unknown) => {
        if ((failure as Error | undefined)?.name !== 'AbortError') said.textContent = 'Sharing didn’t work. Copy the link.';
      });
    // Not a status: a screen reader would read every second of it.
    const left = node('strong', clock(bot.expires - now()));
    const ticking = setInterval(() => (left.textContent = clock(bot.expires - now())), 1000);
    const waiting = status(WAITING);
    stage.show(
      'Give this link to your bot',
      shown.label,
      actions(button('Copy link', copy, 'main'), ...(share ? [button('Share link', shareLink)] : [])),
      said,
      paragraph('It works once, for another ', left, '.'),
      quiet('Send it only to your bot, and keep this page open.'),
      waiting,
      actions(
        button(
          'Cancel',
          () => {
            stop.abort();
            void end(bot);
          },
          'txt',
        ),
      ),
    );
    try {
      const claim = await bot.claimed(stop.signal, (reached) => {
        const text = reached ? WAITING : 'No connection. Still trying…';
        if (waiting.textContent !== text) waiting.textContent = text;
      });
      compare(bot, claim);
    } catch (failure) {
      if (stop.signal.aborted) return;
      failed(bot, failure);
    } finally {
      clearInterval(ticking);
    }
  };

  const compare = (bot: BotLink, claim: BotClaim): void => {
    const called = field('Name in your list', { value: shownName(claim.hint ?? '') || 'My bot' });
    called.input.maxLength = 64;
    stage.show(
      'Is this your bot’s code?',
      node('p', claim.matchCode, 'match'),
      paragraph('Compare it with the code your bot shows.'),
      caution(bold('If it’s different, cancel.'), ' Someone else has used the link.'),
      form('Add', () => add(bot, claim, shownName(called.input.value) || 'My bot'), called.label),
      actions(button('Cancel', () => void end(bot))),
    );
  };

  const add = async (bot: BotLink, claim: BotClaim, name: string): Promise<void> => {
    stage.wait('Adding your bot');
    try {
      await added(claim, name, await bot.add());
    } catch (failure) {
      // A `LinkFailure` and a plain `{code, reason}` end the link. Any other `Error` is a call that failed.
      if (!(failure instanceof Error) || 'reason' in failure) return failed(bot, failure);
      stage.show(
        'Couldn’t add the bot',
        problem('Check your connection and try again.'),
        actions(
          button('Try again', () => add(bot, claim, name), 'main'),
          button('Cancel', () => giveUp(bot, claim, name)),
        ),
      );
    }
  };

  /** Cancel after a yes whose answer was lost: the log says whether the bot is in it. */
  const giveUp = async (bot: BotLink, claim: BotClaim, name: string): Promise<void> => {
    stage.wait('Cancelling');
    try {
      const log = await bot.cancel();
      if (log) await added(claim, name, log);
      else cancelled();
    } catch {
      stage.show(
        'Couldn’t cancel',
        problem('Your bot may have been added. If it’s in your list, you can remove it there.'),
        actions(button('Try again', () => giveUp(bot, claim, name), 'main'), back()),
      );
    }
  };

  /** The bot is in the log. Its name follows; a save that fails is done on the next visit. */
  const added = async (claim: BotClaim, name: string, log: unknown[]): Promise<void> => {
    let saved = true;
    try {
      await record.note(claim.deviceKey, { type: 'bot', name });
      await record.noteLog(log).catch(() => undefined);
      await within(LIST_WAIT_MS, record.sync());
    } catch {
      saved = false;
    }
    stage.show(
      'Bot added',
      paragraph(bold(name), ' now writes as your bot.'),
      quiet('You can remove it in your list of devices.'),
      ...(saved ? [] : [problem('Its name isn’t saved yet. It’s saved on your next visit.')]),
      actions(button('My ID', onDone, 'main')),
    );
  };

  const cancelled = (): void =>
    stage.show(
      'Cancelled',
      paragraph('Nothing was added. The link no longer works.'),
      actions(button('Make a new link', make, 'main'), back()),
    );

  const end = async (bot: BotLink): Promise<void> => {
    cancelled();
    // Only this page could add what answers the link, and it has let go of it. The store hears it too.
    await bot.cancel().catch(() => undefined);
  };

  const failed = (bot: BotLink, failure: unknown): void => {
    stage.show(
      'No bot added',
      problem(whyNot(failure)),
      actions(button('Make a new link', make, 'main'), back()),
    );
    void bot.cancel().catch(() => undefined);
  };

  stage.show(
    TITLE,
    paragraph('It writes in its own name, marked as your bot.'),
    paragraph('It can’t sign in as you and can’t change your ID. You can remove it.'),
    actions(button('Make a link', make, 'main'), back()),
  );
}
