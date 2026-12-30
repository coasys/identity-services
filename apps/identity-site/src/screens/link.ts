import { type BrowserKeyVault, keysSupported, type LinkedKey, type LinkStatus, linkStatus } from '../browserKey';
import { LinkEnded, type LinkRun, runLink } from '../link';
import {
  actions,
  beside,
  bold,
  button,
  identity,
  linkTo,
  node,
  paragraph,
  problem,
  reasonOf,
  type Stage,
  status,
  why,
} from '../look/parts';
import type { MasterVault } from '../masterVault';
import type { PhoneApp } from '../appLink';
import type { StoreClient } from '../store';
import { qrImage, USE_HERE } from './computer';
import { copyButton, OPEN_APP, openApp, steps } from './openApp';
import { DIFFERENT, REMOVE } from './resume';

export interface LinkPageDeps {
  stage: Stage;
  masterVault: Pick<MasterVault, 'load'>;
  vault: BrowserKeyVault;
  store: StoreClient;
  hint: string;
  origin: string;
  /** Erases this browser's key and what it kept with it. */
  unlink: (key: LinkedKey) => Promise<void>;
  /** Goes on with what the person came for, once this browser is linked. Absent: the page says it is done. */
  onLinked?: () => void;
  /** The app on this very phone: a button opens it, in place of the QR code. */
  app?: PhoneApp;
  /** Leads back to the question before this page, where there was one. */
  onBack?: () => void;
  /** The link flow; the default is the real one. */
  run?: (run: LinkRun) => Promise<LinkedKey>;
}

const REMOVED = 'This browser was removed from your ID.';

/**
 * `/link`, the computer's side: a QR code, the identity it would join, the code to type on the phone, and
 * how it ended. The page keeps nothing of a link that did not finish: a reload starts a new one.
 */
export async function runLinkPage(deps: LinkPageDeps): Promise<void> {
  const { stage, vault, store } = deps;

  if (await deps.masterVault.load()) {
    stage.show(
      'Your ID is already here',
      paragraph('This browser is already set up.'),
      actions(linkTo('Add a device', '/d', 'main'), linkTo('My ID', '/me'), linkTo(DIFFERENT, REMOVE, 'txt')),
    );
    return;
  }
  if (!(await keysSupported())) {
    stage.show('This browser is too old', paragraph('Update it, or use another one.'));
    return;
  }

  const check = async (): Promise<void> => {
    let found: LinkStatus;
    try {
      found = await linkStatus(vault, store);
    } catch (failure) {
      stage.show(
        'Couldn’t check this browser',
        problem(reasonOf(failure)),
        actions(button('Try again', () => check(), 'main')),
      );
      return;
    }
    if (found.state === 'linked') showLinked(found.key);
    else await start(found.state === 'removed' ? REMOVED : undefined);
  };

  const showLinked = (key: LinkedKey, fresh = false): void => {
    if (fresh && deps.onLinked) return deps.onLinked();
    stage.show(
      'This browser is linked',
      paragraph('If you lose this computer, remove the browser on your phone.'),
      identity(key.scid),
      actions(
        linkTo('My ID', '/me', 'main'),
        button('Remove from this browser', () => unlink(key), 'txt'),
      ),
    );
  };

  const unlink = async (key: LinkedKey): Promise<void> => {
    await deps.unlink(key);
    showUnlinked(stage, () => void start());
  };

  const start = async (note?: string): Promise<void> => {
    const stop = new AbortController();
    /** The ID is in the app on this phone, until the person asks for the QR code. */
    let app = deps.app;
    const cancel = button(
      'Cancel',
      () => {
        stop.abort();
        ended('cancelled');
      },
      'txt',
    );
    const back = button(
      'Back',
      () => {
        stop.abort();
        deps.onBack?.();
      },
      'txt',
    );
    const said = note ? [problem(note)] : [];
    const safe = why(
      'This browser can sign in as you. Your master key stays on your phone, and you can remove this browser there at any time.',
    );
    const showApp = (link: string, href: string): void => {
      const { link: open, missing } = openApp(href);
      const qr = (): void => {
        app = undefined;
        showQr(link);
      };
      stage.show(
        'Use your ID from the app',
        ...said,
        steps(['Open the app and continue there.'], ['Come back to this browser for a code.']),
        safe,
        actions(open),
        missing,
        status('Waiting for the app…'),
        actions(button('Show a QR code', qr, 'txt'), deps.onBack ? back : cancel),
      );
    };
    const showQr = (link: string): void =>
      stage.show(
        'Use your ID in this browser',
        ...(deps.onLinked ? [paragraph('No ID yet? Scan the same code.')] : []),
        beside(
          qrImage(link, 'QR code to scan with your phone', 'L'),
          ...said,
          steps(
            ['Open ', bold('coasys.id'), ' on your phone.'],
            ['Tap ', bold('Add a device'), '.'],
            ['Scan this code.'],
          ),
          safe,
          status('Waiting for your phone…'),
          actions(cancel, ...(deps.onBack ? [back] : [])),
        ),
      );
    try {
      const key = await (deps.run ?? runLink)({
        store,
        vault,
        hint: deps.hint,
        origin: deps.origin,
        signal: stop.signal,
        onCode: (link) => {
          if (stop.signal.aborted) return;
          const href = app?.link(link, true);
          if (href) showApp(link, href);
          else {
            app = undefined;
            showQr(link);
          }
        },
        onIdentity: (scid) =>
          new Promise((resolve) => {
            stop.signal.addEventListener('abort', () => resolve(false), { once: true });
            stage.show(
              'Is this your ID?',
              paragraph(app ? 'Check that the app showed the same ID.' : 'Check that your phone shows the same ID.'),
              identity(scid),
              actions(
                button('Yes, it’s mine', () => resolve(true), 'main'),
                button('No', () => {
                  stop.abort();
                  ended('cancelled');
                }),
              ),
            );
          }),
        onMatch: (code) => {
          if (stop.signal.aborted) return;
          if (app) {
            stage.show(
              'Type this code in the app',
              node('p', code, 'match'),
              paragraph('Enter it only in your own Coasys ID app. Don’t read it out to anyone.'),
              actions(linkTo(OPEN_APP, app.open, 'main'), copyButton(code)),
              status('Waiting for the app…'),
              actions(cancel),
            );
            return;
          }
          stage.show(
            'Type this code on your phone',
            node('p', code, 'match'),
            paragraph('Enter it only on your own phone. Don’t read it out to anyone.'),
            status('Waiting for your phone…'),
            actions(cancel),
          );
        },
      });
      showLinked(key, true);
    } catch (failure) {
      // The person's own Cancel has shown its screen, and may have started a new link since.
      if (stop.signal.aborted) return;
      if (failure instanceof LinkEnded) ended(failure.end);
      else
        stage.show(
          'Couldn’t link',
          problem(reasonOf(failure)),
          actions(button('Try again', () => void start(), 'main')),
        );
    }
  };

  const ended = (end: LinkEnded['end']): void => {
    const [title, text] = {
      expired: ['This code expired', 'Codes work for a few minutes. Show a new one.'],
      refused: ['Your phone didn’t approve', 'The code was wrong, or you cancelled on your phone.'],
      cancelled: ['Linking cancelled', 'This browser wasn’t linked.'],
      'app-offer': [
        'This link is for an app',
        'A web page can’t have an app’s access. This browser wasn’t linked. Open coasys.id on your phone and scan a new code.',
      ],
      ended: ['Linking stopped', 'This browser wasn’t linked.'],
    }[end];
    stage.show(
      title,
      paragraph(text),
      actions(
        button(deps.app ? 'Try again' : 'Show a new code', () => void start(), 'main'),
        ...(deps.onBack ? [button('Back', deps.onBack, 'txt')] : []),
      ),
    );
  };

  await check();
}

/** After the person unlinked this browser. */
export function showUnlinked(stage: Stage, again: () => void): void {
  stage.show(
    'Removed from this browser',
    paragraph('This browser is still on your list of devices. Remove it there on your phone.'),
    actions(button(USE_HERE, again), linkTo(DIFFERENT, '/', 'txt')),
  );
}
