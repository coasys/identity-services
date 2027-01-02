import { type Holds } from '../holder';
import { HostJoinError } from '../hostJoin';
import { shownAddress } from '../hosts';
import { actions, beside, bold, button, linkTo, node, paragraph, problem, quiet, type Stage } from '../look/parts';
import { type HostInfo, JOIN_REFUSED, refusalOf } from '../session';
import { qrImage } from './computer';
import { Screen } from './connect';
import { goBack, openApp } from './openApp';

/** What `/invite` needs from its page: the person's state, and the two calls to the host. */
export interface InviteDeps {
  stage: Stage;
  /** The host and secret of the link, or `undefined` for a link that names no host. */
  invite: { host: string; secret?: string } | undefined;
  /** The whole link, for the QR code a browser without the master key shows. */
  link: string;
  /** Finishes a key change that an earlier visit left open (`resumeChange`); runs before anything uses the master key. */
  resume: () => Promise<void>;
  /** Calls `react` when another tab removes the ID (`followRemoval`); only where this browser holds one. */
  follow: (react: () => void) => Promise<void>;
  /** Whether the host is one of the person's devices already. */
  listed: (host: string) => Promise<boolean>;
  /** What this browser holds of the person's ID. */
  holds: () => Promise<Holds>;
  /** Whether this browser offers create and restore (a phone): where it does not, there is no ID to make here. */
  makesIds: boolean;
  hostInfo: (host: string) => Promise<HostInfo>;
  /** Adds the host as a device of the person; throws `HostJoinError` with the reason in words. */
  join: (host: string, secret: string | undefined) => Promise<void>;
  /** Opens this same link in the app, in the browser of a phone that may have it. None for an invite with a secret. */
  app?: string;
  /** This is the browser of a phone that may have the app. */
  hasApp?: boolean;
  /** A browser on this very phone waits for the host. It changes words only. */
  here?: boolean;
  /** Where "Back to Coasys" leads, if the build lists the Coasys app. */
  back?: string;
}

/** Where a person with no ID makes or restores one. */
const CREATE_ROUTE = '/create';
const RESTORE_ROUTE = '/restore';
const ME_ROUTE = '/me';

/** The refusals that a retry would not change. An earlier entry clears in a few minutes. */
const refusals: string[] = Object.values(JOIN_REFUSED).filter((text) => text !== JOIN_REFUSED.earlierEntry);

/** A camera app opens the link in the phone's default browser, which may not be the one that holds the ID. */
const HAVE_ONE = 'Have an ID already? Open the link in the browser that holds it.';

/**
 * `/invite`: an operator's invite link, opened. Only the page that holds the master key adds the host, and only after
 * `Screen.newHost`, where the person reads the whole address and ticks the box. The link's text is never shown but the
 * address itself: no name, no note.
 */
export async function runInvite(deps: InviteDeps): Promise<void> {
  const { stage, invite } = deps;
  const screen = new Screen(stage);
  if (!invite) {
    return stage.show(
      'This link doesn’t work',
      paragraph('Open the invite link again, or ask the host’s operator for a new one.'),
    );
  }
  const address = shownAddress(invite.host);
  await deps.resume();
  await deps.follow(() =>
    screen.message('This ID was removed', 'Open the invite link again when you have an ID.'),
  );
  const holds = await deps.holds();

  if (holds === 'phone') return addHost();
  if (holds === 'nothing' && deps.makesIds) {
    return stage.show(
      'Create your ID first',
      paragraph('This browser has no ID yet.'),
      quiet('Create or restore your ID here, then open the invite link again.'),
      quiet(HAVE_ONE),
      actions(linkTo('Create my ID', CREATE_ROUTE, 'main'), linkTo('Restore my ID', RESTORE_ROUTE)),
      ...(deps.hasApp ? [paragraph('Is your ID in the Coasys ID app on this phone?'), ...appWay('plain')] : []),
    );
  }
  if (holds === 'linked' && deps.hasApp) {
    return stage.show(
      'Add this host in the app',
      node('p', address, 'address host'),
      paragraph('This browser can sign in with your ID, but it can’t add a host.'),
      ...appWay('main'),
    );
  }
  return phoneGuidance(holds === 'linked');

  /** From the browser of a phone to the app on it. An invite with a secret has no link: another app can take the scheme. */
  function appWay(kind: 'main' | 'plain'): HTMLElement[] {
    const qr = button('Show QR code', () => phoneGuidance(holds === 'linked'), deps.app ? 'txt' : 'plain');
    if (deps.app) {
      const { link, missing } = openApp(deps.app, kind);
      return [actions(link), missing, actions(qr)];
    }
    return [
      paragraph(
        bold('This invite is private.'),
        ' This page doesn’t pass it to the app, because another app could take it.',
      ),
      paragraph('Open the invite link on another screen and scan the QR code there with the app.'),
      actions(qr),
    ];
  }

  /** A browser without the master key cannot add a host: the phone that holds it opens the link. */
  function phoneGuidance(linked: boolean): void {
    stage.show(
      'Open this on your phone',
      beside(
        qrImage(deps.link, 'QR code of the invite link', 'L'),
        paragraph(
          linked
            ? 'This browser can sign in with your ID, but it can’t add a host.'
            : 'You need the phone that holds your ID to add a host.',
        ),
        paragraph('Scan this code with your phone to open the invite link there.'),
        quiet(HAVE_ONE),
        quiet('Don’t show this code to anyone else.'),
        quiet('No phone? In Coasys on your computer, go to Settings > Devices > Add a hosted device and paste the link.'),
      ),
    );
  }

  /** The ways on from the end of a join, on a phone that also runs this page as an app, with nothing to close. */
  function waysOn(): HTMLElement {
    return actions(linkTo('My ID', ME_ROUTE, 'main'), ...(deps.back ? [linkTo('Back to Coasys', deps.back)] : []));
  }

  /** `again`: the person knows that the host is on their list, and wants a new entry at it. */
  async function addHost(again = false): Promise<void> {
    screen.message('One moment', 'Checking the host…');
    if (!again && (await deps.listed(invite!.host).catch(() => false))) return alreadyJoined();
    let info: HostInfo;
    try {
      info = await deps.hostInfo(invite!.host);
    } catch {
      return failed('Can’t reach this host', 'Check the address, or try again later.', true, again);
    }
    const refused = refusalOf(info, invite!.secret);
    if (refused) return failed('Can’t join this host', refused, false);

    if (!(await screen.newHost(address, true))) {
      return stage.show('Nothing was added', paragraph('The host isn’t one of your devices.'), waysOn());
    }
    screen.message('Setting up', 'This host becomes one of your devices. This takes a moment.');
    try {
      await deps.join(invite!.host, invite!.secret);
    } catch (failure) {
      const known = failure instanceof HostJoinError;
      return failed(
        'Couldn’t add this host',
        known ? failure.message : 'Something went wrong. Try again.',
        !known || !refusals.includes(failure.message),
        again,
      );
    }
    stage.show(
      'Host added',
      node('p', address, 'address host'),
      paragraph('It is now one of your devices.'),
      ...(deps.here
        ? [goBack(), quiet('It continues there by itself.')]
        : [quiet('Are you signing in on another screen? Then it continues there by itself.')]),
      waysOn(),
    );
  }

  /** A host of the person's list. One that lost them (its data is new) needs a new entry, or a sign-in there never works. */
  function alreadyJoined(): void {
    stage.show(
      'Host already added',
      node('p', address, 'address host'),
      paragraph('This host is already one of your devices.'),
      waysOn(),
      quiet('Does it say that it doesn’t know you? Then add it again.'),
      actions(button('Add it again', () => void addHost(true))),
    );
  }

  /** `again`: the same step may work next time; a refusal of the host would not. */
  function failed(title: string, text: string, again: boolean, retry = false): void {
    stage.show(
      title,
      node('p', address, 'address host'),
      problem(text),
      actions(
        ...(again ? [button('Try again', () => void addHost(retry), 'main')] : []),
        linkTo('My ID', ME_ROUTE, again ? 'plain' : 'main'),
      ),
    );
  }
}
