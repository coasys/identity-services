import { type Holds } from '../holder';
import { HostJoinError } from '../hostJoin';
import { shownAddress } from '../hosts';
import { actions, beside, button, linkTo, node, paragraph, problem, quiet, type Stage } from '../look/parts';
import { type HostInfo, JOIN_REFUSED, refusalOf } from '../session';
import { qrImage } from './computer';
import { Screen } from './connect';

/** What `/invite` needs from its page: the person's state, and the two calls to the host. */
export interface InviteDeps {
  stage: Stage;
  /** The host and secret of the link, or `undefined` for a link that names no host. */
  invite: { host: string; secret?: string } | undefined;
  /** The whole link, for the QR code a browser without the master key shows. */
  link: string;
  /** What this browser holds of the person's ID. */
  holds: () => Promise<Holds>;
  /** Whether this browser offers create and restore (a phone): where it does not, there is no ID to make here. */
  makesIds: boolean;
  hostInfo: (host: string) => Promise<HostInfo>;
  /** Adds the host as a device of the person; throws `HostJoinError` with the reason in words. */
  join: (host: string, secret: string | undefined) => Promise<void>;
  /** Where "Back to Coasys" leads, if the build lists the Coasys app. */
  back?: string;
}

/** Where a person with no ID makes or restores one. */
const CREATE_ROUTE = '/create';
const RESTORE_ROUTE = '/restore';

const refusals: string[] = Object.values(JOIN_REFUSED);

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
      paragraph('Ask the host’s operator for a new invite link.'),
    );
  }
  const address = shownAddress(invite.host);
  const holds = await deps.holds();

  if (holds === 'phone') return addHost();
  if (holds === 'nothing' && deps.makesIds) {
    return stage.show(
      'Create your ID first',
      paragraph('This browser has no ID yet.'),
      quiet('Create or restore your ID here, then open the invite link again.'),
      actions(linkTo('Create my ID', CREATE_ROUTE, 'main'), linkTo('Restore my ID', RESTORE_ROUTE)),
    );
  }
  return phoneGuidance(holds === 'linked');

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
        quiet('Don’t show this code to anyone else.'),
        quiet('No phone? In Coasys on your computer, go to Settings > Devices > Add a hosted device and paste the link.'),
      ),
    );
  }

  async function addHost(): Promise<void> {
    screen.message('One moment', 'Looking at the host…');
    let info: HostInfo;
    try {
      info = await deps.hostInfo(invite!.host);
    } catch {
      return failed('Can’t reach this host', 'Check the link, or try again later.', true);
    }
    const refused = refusalOf(info, invite!.secret);
    if (refused) return failed('Can’t join this host', refused, false);

    if (!(await screen.newHost(address, true))) {
      return screen.message('Nothing was added', 'You can close this page.');
    }
    screen.message('Setting up', 'This host becomes one of your devices. This takes a moment.');
    try {
      await deps.join(invite!.host, invite!.secret);
    } catch (failure) {
      const known = failure instanceof HostJoinError;
      return failed(
        'Could not add this host',
        known ? failure.message : 'Something went wrong. Try again.',
        !known || !refusals.includes(failure.message),
      );
    }
    stage.show(
      'Host added',
      node('p', address, 'address host'),
      paragraph('It is now one of your devices.'),
      ...(deps.back ? [actions(linkTo('Back to Coasys', deps.back, 'main'))] : []),
    );
  }

  /** `again`: the same step may work next time; a refusal of the host would not. */
  function failed(title: string, text: string, again: boolean): void {
    stage.show(
      title,
      node('p', address, 'address host'),
      problem(text),
      ...(again ? [actions(button('Try again', () => void addHost(), 'main'))] : []),
    );
  }
}
