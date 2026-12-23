import { isDeviceLink, openBrowserLink, type OpenLink } from '../approveLink';
import { CameraError, scan as scanCamera } from '../camera';
import { LIST_WAIT_MS, SAVE_WAIT_MS, within } from '../hosts';
import {
  actions,
  bold,
  button,
  caution,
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
import type { MasterVault } from '../masterVault';
import { type PhoneRecord, shownName } from '../record';
import type { StoreClient } from '../store';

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
}

/** What the person must know before anything is sent. The same words for both ways of scanning. */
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
  Gone: 'Linking stopped on the computer.',
  AsksForMaster: 'That browser asked for more access than a link allows.',
  MasterNotAllowed: 'A web page can’t hold your master key.',
  NotASignIn:
    'That code is from an app, and this page links only browsers. On the computer, open coasys.id in a browser and scan the code there.',
  NotMaster: 'This phone has an old master key. Restore your ID with your recovery phrase.',
};

const why = (failure: unknown): string => {
  const { reason, code } = (failure ?? {}) as { reason?: string; code?: string };
  return reasons[reason ?? ''] ?? reasons[code ?? ''] ?? reasonOf(failure);
};

/**
 * `/d`, the phone's side. The code comes from the camera only: the page has no field to paste a link into,
 * and a link the phone's own camera opened gets the same warning and does nothing before the person goes on.
 */
export async function runApprovePage(deps: ApprovePageDeps): Promise<void> {
  const { stage, vault, store, record } = deps;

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

  const camera = async (): Promise<void> => {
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

  const open = async (text: string): Promise<void> => {
    stage.wait('Linking');
    let link: OpenLink;
    // What an earlier visit left undone goes first: it may add this browser's own key to the log.
    await within(SAVE_WAIT_MS, record.sync()).catch(() => undefined);
    try {
      link = await openBrowserLink({ vault, store }, text);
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
    stage.show(
      'Look at the computer',
      paragraph('If it shows the same ID, approve it there.'),
      identity(link.scid),
      status('Waiting for the computer…'),
      actions(cancel),
    );
    try {
      const { hint, deviceKey } = await link.claimed(stop.signal);
      askCode(link, deviceKey, shownName(hint ?? '') || 'A browser', cancel);
    } catch (failure) {
      if (stop.signal.aborted) return;
      await link.cancel().catch(() => undefined);
      failed(failure);
    }
  };

  const askCode = (link: OpenLink, deviceKey: string, name: string, cancel: HTMLElement): void => {
    const code = field('Code on the computer', { code: true });
    code.input.setAttribute('autocapitalize', 'characters');
    code.input.classList.add('upper');
    code.input.maxLength = 12;
    const approve = async (): Promise<void> => {
      const typed = code.input.value;
      if (!typed.trim()) return code.input.focus();
      stage.wait('Linking');
      await finish(link, deviceKey, name, typed);
    };
    stage.show(
      'Type the code from the computer',
      items({ icon: 'laptop', title: name, details: ['The name the browser gave itself'] }),
      form('Add this browser', approve, code.label, quiet('For sign-in on web pages only. You have one try.')),
      actions(cancel),
    );
    code.input.focus();
  };

  const finish = async (link: OpenLink, deviceKey: string, name: string, typed: string): Promise<void> => {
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
          button('Try again', () => void finish(link, deviceKey, name, typed), 'main'),
          button('Cancel', () => void end(link)),
        ),
      );
      return;
    }
    await share(deviceKey, name);
  };

  /** Seals the list again, so that the linked browser reads it. The link stands without it. */
  const share = async (deviceKey: string, name: string): Promise<void> => {
    let shared = true;
    try {
      await record.note(deviceKey, { type: 'browser', name });
      await within(LIST_WAIT_MS, record.sync());
    } catch {
      shared = false;
    }
    stage.show(
      'Browser added',
      paragraph('If you lose that computer, remove the browser on this phone.'),
      ...(shared ? [] : [problem('Your list of devices hasn’t reached it yet.')]),
      actions(
        ...(shared ? [] : [button('Send the list again', () => share(deviceKey, name), 'main')]),
        linkTo('My ID', '/me', shared ? 'main' : 'plain'),
      ),
    );
  };

  const end = async (link: OpenLink): Promise<void> => {
    stage.show(
      'Linking cancelled',
      paragraph('Nothing was linked.'),
      actions(button('Scan again', () => void camera(), 'main')),
    );
    await link.cancel().catch(() => undefined);
  };

  const failed = (failure: unknown): void =>
    stage.show('Not linked', problem(why(failure)), actions(button('Scan again', () => void camera(), 'main')));

  if (deps.opened !== undefined) {
    if (isDeviceLink(deps.opened)) fromPhoneCamera(deps.opened);
    else failed({ reason: 'Malformed' });
  } else intro();
}
