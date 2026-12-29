import { isDeviceLink, openDeviceLink, type OpenLink, shownBy } from '../approveLink';
import { CameraError, scan as scanCamera } from '../camera';
import { LIST_WAIT_MS, SAVE_WAIT_MS, within } from '../hosts';
import {
  actions,
  bold,
  button,
  caution,
  choices,
  field,
  form,
  identity,
  items,
  linkTo,
  node,
  paragraph,
  problem,
  quiet,
  reasonOf,
  type Stage,
  status,
} from '../look/parts';
import { INVITE_ROUTE, inviteLink, ownInvite } from '../inviteLink';
import type { MasterVault } from '../masterVault';
import { type PhoneRecord, shownName } from '../record';
import type { StoreClient } from '../store';
import { goBack } from './openApp';

export interface ApprovePageDeps {
  stage: Stage;
  vault: MasterVault;
  store: StoreClient;
  /** The person's list of devices, which the linked browser reads. */
  record: Pick<PhoneRecord, 'sync' | 'note'>;
  /** The device link this page was opened with (by the phone's camera), taken out of the address. */
  opened?: string;
  /** The camera; the default is the real one. */
  scan?: typeof scanCamera;
  /** The origin of this site, whose links a scanned code may name. */
  site: string;
  /** `opened` came from a browser on this very phone, by its own word: any page can say so. It changes words only. */
  here?: boolean;
  /** Opens another page of the site. */
  go?: (path: string) => void;
}

/** What the person must know before a browser gets anything. The same words for both ways of scanning. */
const warning = () =>
  caution(
    'This lets another browser sign in as you, on web pages only, until you remove it. ',
    bold('If someone sent you this code or link, stop here.'),
  );

const reasons: Record<string, string> = {
  WrongCode: 'That code doesn’t match the one on the computer.',
  Expired: 'The code has expired.',
  TooLong: 'That code doesn’t work. Check the clock on both devices.',
  OtherStore: 'That code is from another Coasys site.',
  Malformed: 'That isn’t a Coasys link code.',
  // As the core calls a text that it cannot read.
  malformed: 'That isn’t a Coasys link code.',
  Gone: 'Linking stopped on the computer.',
  NotAnApp: 'That code is for a browser. Scan the code the app shows.',
  AsksForMaster: 'That browser asked for more access than a link allows.',
  NotASignIn: 'That code is for an app. Scan the code in the computer’s browser.',
  NotMaster: 'This phone has an old master key. Restore your ID with your recovery phrase.',
};

/** What is said otherwise when the browser is on this very phone. */
const reasonsHere: Record<string, string> = {
  WrongCode: 'That code doesn’t match the one in your browser.',
  TooLong: 'That code doesn’t work. Check this phone’s clock.',
  Gone: 'Linking stopped in your browser.',
};

const why = (failure: unknown, here = false): string => {
  const { reason, code } = (failure ?? {}) as { reason?: string; code?: string };
  return (here ? reasonsHere[reason ?? ''] : undefined) ?? reasons[reason ?? ''] ?? reasons[code ?? ''] ?? reasonOf(failure);
};

/**
 * `/d`, the phone's side. The code comes from the camera only: the page has no field to paste a link into,
 * and a link the phone's own camera opened gets the same warning and does nothing before the person goes on.
 *
 * A browser's code goes on from there. An app's code takes a step of its own first (`askApp`), because an app acts
 * as the person everywhere. An app shows its code bare and never as a link, so nobody can send one to be opened.
 *
 * The camera also takes the code of a host (`/invite` of this site): that page asks about the host, and this one only
 * goes there.
 */
export async function runApprovePage(deps: ApprovePageDeps): Promise<void> {
  const { stage, vault, store, record } = deps;
  /** The link in progress is of a browser on this phone. A scan is of another screen. */
  let here = !!deps.here;
  const site = new URL(deps.site).host;

  if (!(await vault.load())) {
    stage.show(
      'No ID on this phone',
      paragraph('Open this page on the phone that holds it, or restore your ID here.'),
      actions(linkTo('Create my ID', '/create', 'main'), linkTo('I already have one', '/restore')),
    );
    return;
  }

  const intro = (): void =>
    stage.show(
      'Is the computer in front of you?',
      paragraph('Open ', bold('coasys.id/link'), ' in its browser and scan the code.'),
      warning(),
      quiet('In the Coasys app, choose “Link this computer”. You’ll confirm on this page before an app is linked.'),
      actions(
        button('Scan the code', () => void camera(), 'main'),
        linkTo('Stop', '/me'),
      ),
    );

  const fromPhoneCamera = (link: string): void =>
    stage.show(
      'Is the computer in front of you?',

      warning(),
      actions(
        button('Yes, it’s in front of me', () => void open(link), 'main'),
        button('Stop', intro),
      ),
    );

  /**
   * A browser on this phone opened the app. Nothing proves which page did: the person says that they pressed the button,
   * and the code they type later is on the page of that browser only.
   */
  const fromBrowserHere = (link: string): void =>
    stage.show(
      'Sign in with your browser?',
      paragraph('Continue only if you just opened this app from ', bold(site), ' in this phone’s browser.'),
      warning(),
      actions(
        button('Continue', () => void open(link), 'main'),
        linkTo('Stop', '/me'),
      ),
    );

  const camera = async (): Promise<void> => {
    here = false;
    const video = node('video', '', 'camera');
    video.setAttribute('aria-label', 'Camera');
    const hint = status('Point the camera at the code on the computer.');
    let stop: (() => void) | undefined;
    let left = false;
    const leave = () => {
      left = true;
      stop?.();
    };
    stage.show(
      'Scan the code',
      video,
      hint,
      actions(
        button(
          'Cancel',
          () => {
            leave();
            intro();
          },
          'txt',
        ),
      ),
    );
    try {
      stop = await (deps.scan ?? scanCamera)(video, (text) => {
        if (left) return;
        const invite = ownInvite(text, deps.site);
        if (invite) {
          leave();
          stage.wait('One moment');
          return (deps.go ?? ((path) => window.location.assign(path)))(inviteLink(INVITE_ROUTE, invite));
        }
        if (!isDeviceLink(text)) {
          hint.textContent = 'That isn’t a Coasys link code.';
          return;
        }
        leave();
        void open(text);
      });
      // The person left, or the first picture had the code, while the camera was starting.
      if (left) stop();
    } catch (failure) {
      if (left) return;
      const kind = failure instanceof CameraError ? failure.problem : 'failed';
      stage.show(
        'No camera',
        problem(
          {
            denied: 'The camera is blocked. Allow it for this site in your browser settings, then try again.',
            none: 'This device has no camera this page can use.',
            failed: 'The camera didn’t start. Close other apps that use it, then try again.',
          }[kind],
        ),
        actions(button('Try again', () => void camera(), 'main')),
      );
    }
  };

  /** Reads what kind of code it is, which sends nothing, and goes on with the words for it. */
  const open = async (text: string): Promise<void> => {
    try {
      if ((await shownBy(text)) === 'device') askApp(text);
      else await start(text, false);
    } catch (failure) {
      failed(failure);
    }
  };

  /** The step before anything is sent to an app: what a yes gives away, and a tick, so that no run of taps gets through. */
  const askApp = (text: string): void => {
    const sure = choices('checkbox', 'Before you continue', [
      {
        value: 'mine',
        title: 'The app is open in front of me, and I chose “Link this computer” in it',
      },
    ]);
    const go = (): void => {
      if (sure.chosen().length) return void start(text, true);
      sure.element.querySelector('input')?.focus();
    };
    stage.show(
      'Do everything in your name?',
      paragraph('This code is from an app.'),
      caution(
        bold('It can write, sign and join in your name.'),
        ' This lasts until you remove it on this phone.',
      ),
      paragraph(
        'The app shows its code in its own window. ',
        bold('If this code is on a web page, or someone sent it to you, stop.'),
      ),
      sure.element,
      actions(
        button('Allow this app', go, 'danger'),
        button('Stop', intro),
      ),
      quiet('Your master key stays on this phone.'),
    );
  };

  const start = async (text: string, app: boolean): Promise<void> => {
    stage.wait('Linking');
    let link: OpenLink;
    // What an earlier visit left undone goes first: it may add this browser's own key to the log.
    await within(SAVE_WAIT_MS, record.sync()).catch(() => undefined);
    try {
      link = await openDeviceLink({ vault, store }, text, app ? 'device' : 'sign-in');
    } catch (failure) {
      failed(failure);
      return;
    }
    const stop = new AbortController();
    const cancel = button(
      'Cancel',
      () => {
        stop.abort();
        void end(link);
      },
      'txt',
    );
    if (here) {
      stage.show(
        'Your browser is next',
        goBack(),
        paragraph('If it shows this same ID, approve it there. Then come back here with the code.'),
        identity(link.scid),
        status('Waiting for your browser…'),
        actions(cancel),
      );
    } else {
      stage.show(
        'Look at the computer',
        paragraph('If it shows the same ID, approve it there.'),
        identity(link.scid),
        status('Waiting for the computer…'),
        actions(cancel),
      );
    }
    try {
      const { hint, deviceKey } = await link.claimed(stop.signal);
      const name = shownName(hint ?? '') || (app ? 'My computer' : 'A browser');
      askCode({ link, deviceKey, name, app }, cancel);
    } catch (failure) {
      if (stop.signal.aborted) return;
      await link.cancel().catch(() => undefined);
      failed(failure);
    }
  };

  /** A device that claimed its offer, and what it is called in the person's list. */
  interface Claimed {
    link: OpenLink;
    deviceKey: string;
    name: string;
    app: boolean;
  }

  const askCode = (claimed: Claimed, cancel: HTMLElement): void => {
    const { name, app } = claimed;
    const code = field(here ? 'Code in your browser' : 'Code on the computer', { code: true });
    code.input.setAttribute('autocapitalize', 'characters');
    code.input.classList.add('upper');
    code.input.maxLength = 12;
    // An app says no name of its own, so the person gives it one.
    const called = field('Name in your list', { value: name });
    called.input.maxLength = 64;
    const approve = async (): Promise<void> => {
      const typed = code.input.value;
      if (!typed.trim()) return code.input.focus();
      stage.wait('Linking');
      await finish(app ? { ...claimed, name: shownName(called.input.value) || name } : claimed, typed);
    };
    stage.show(
      here ? 'Type the code from your browser' : 'Type the code from the computer',
      ...(here ? [paragraph('It’s on the page ', bold(site), '. Is there no code? Then stop.')] : []),
      ...(app ? [] : [items({ icon: here ? 'phone' : 'laptop', title: name, details: ['The name the browser gave itself'] })]),
      app
        ? form(
            'Add this app',
            approve,
            code.label,
            called.label,
            quiet('It can do everything in your name. You have one try at the code.'),
          )
        : form('Add this browser', approve, code.label, quiet('For sign-in on web pages only. You have one try.')),
      actions(cancel),
    );
    code.input.focus();
  };

  const finish = async (claimed: Claimed, typed: string): Promise<void> => {
    const { link } = claimed;
    try {
      await link.approve(typed);
    } catch (failure) {
      // A plain `{code, reason}` is the core's refusal: the link is over. An `Error` is a lost call to the store.
      if (!(failure instanceof Error)) {
        failed(failure);
        return;
      }
      stage.show(
        'Couldn’t save the link',
        problem(reasonOf(failure)),
        actions(
          button('Try again', () => void finish(claimed, typed), 'main'),
          button('Cancel', () => void end(link)),
        ),
      );
      return;
    }
    await share(claimed);
  };

  /** Seals the list again, so that the linked device reads it. The link stands without it. */
  const share = async (claimed: Claimed): Promise<void> => {
    const { deviceKey, name, app } = claimed;
    let shared = true;
    /** The person has no host at all, by the list that was just read. */
    let noHost = false;
    try {
      await record.note(deviceKey, { type: app ? 'app' : 'browser', name });
      const { hosts, unlisted } = await within(LIST_WAIT_MS, record.sync());
      noHost = !app && !hosts.length && !unlisted.length;
    } catch {
      shared = false;
    }
    stage.show(
      app ? 'App added' : 'Browser added',
      ...(app ? [paragraph(bold('Now confirm on the computer too.'), ' The app joins only after that.')] : []),
      ...(here
        ? noHost
          ? []
          : [goBack(), quiet('It continues there by itself.')]
        : [paragraph(`If you lose that computer, remove the ${app ? 'app' : 'browser'} on this phone.`)]),
      ...(noHost ? [paragraph('You need a host to sign in, and you have none yet.')] : []),
      ...(shared ? [] : [problem('Your list of devices hasn’t reached it yet.')]),
      actions(
        ...(shared ? [] : [button('Send the list again', () => share(claimed), 'main')]),
        ...(noHost ? [linkTo('Add a host', '/me#add', 'main')] : []),
        linkTo('My ID', '/me', shared && !noHost ? 'main' : 'plain'),
      ),
    );
  };

  const end = async (link: OpenLink): Promise<void> => {
    stage.show(
      'Linking cancelled',
      paragraph('Nothing was linked.'),
      actions(again()),
    );
    await link.cancel().catch(() => undefined);
  };

  const failed = (failure: unknown): void =>
    stage.show(
      'Not linked',
      problem(why(failure, here)),
      ...(here ? [paragraph('Go back to your browser and start again there.')] : []),
      actions(again()),
    );

  /** The way on after an end. A browser on this phone starts a link itself. */
  const again = (): HTMLElement =>
    here ? linkTo('My ID', '/me', 'main') : button('Scan again', () => void camera(), 'main');

  if (deps.opened !== undefined) {
    if (isDeviceLink(deps.opened)) (here ? fromBrowserHere : fromPhoneCamera)(deps.opened);
    else failed({ reason: 'Malformed' });
  } else intro();
}
