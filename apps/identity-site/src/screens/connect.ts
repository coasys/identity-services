import type { HostList, NoHosts } from '../hosts';
import { hostUrl, isPrivateAddress } from '../hostUrl';
import {
  actions,
  appCard,
  beside,
  bold,
  button,
  caution,
  choices,
  field,
  form,
  linkTo,
  node,
  paragraph,
  type Piece,
  problem,
  quiet,
  type Stage,
  status,
} from '../look/parts';
import { nodePicker } from '../nodePicker';
import { permissionView } from '../permissionView';
import { JOIN_REFUSED, type SignupPolicy } from '../session';
import { LINK_ROUTE, qrImage, USE_HERE } from './computer';

/** What to do when there is no host to pick, on the phone and on a computer. */
const NO_HOSTS: Record<NoHosts, { phone: string; computer: string }> = {
  none: {
    phone: 'You have no host yet. Enter the address of one.',
    computer: 'You have no host yet. Enter the address of one. You add it on your phone.',
  },
  unnamed: {
    phone: 'Your host’s address is missing. Enter it here.',
    computer: 'Your host’s address is missing. Add it at coasys.id on your phone.',
  },
  'not-shared': {
    phone: 'This phone can’t open your list of hosts. Enter your recovery phrase at coasys.id/restore to open it.',
    computer: 'Your hosts aren’t in this browser yet. Open coasys.id on your phone, then try again.',
  },
  removed: {
    phone: 'This phone was removed from your devices. Restore your ID with your recovery phrase to use it here.',
    computer: 'This browser was removed from your devices.',
  },
  failed: {
    phone: 'Your hosts didn’t load. Enter the address of one.',
    computer: 'Your hosts didn’t load. Enter the address of one, or try again later.',
  },
};

/** The one screen of `/connect`. Each call replaces what the person sees. */
export class Screen {
  private app = '';
  private asks: HTMLElement[] = [];

  constructor(readonly stage: Stage) {}

  message(title: string, text = ''): void {
    this.stage.show(title, ...(text ? [paragraph(text)] : []));
  }

  /** Why it did not work. `onBack` tells the app, once the person has read it. */
  failed(text: string, onBack: () => void): void {
    const back = (): void => {
      onBack();
      this.message('You can close this window');
    };
    this.stage.show('Couldn’t sign in', problem(text), actions(button('Back to the app', back, 'main')));
  }

  /** This browser cannot sign in any more. `onLink` links it in this window; without it the way is a link. */
  needsLink(text: string, onLink?: () => void): void {
    this.stage.show(
      'Use your ID in this browser',
      paragraph(text),
      ...(onLink ? [] : [paragraph('After that, go back to the app and sign in again.')]),
      actions(onLink ? button(USE_HERE, onLink, 'main') : linkTo(USE_HERE, LINK_ROUTE, 'main')),
    );
  }

  /**
   * Who is asking: the name this site's list gives the app and the exact origin the browser reported, never a
   * name the app chose. Both stay above every screen after this call; what the app asks for is on the screen
   * with the go-ahead, whole.
   */
  askedBy(appName: string, origin: string, asks: string, uncheckedCover = false, unlisted = false): void {
    this.app = appName;
    this.stage.above = unlisted ? appCard('Unknown app', origin, false) : appCard(appName, origin);
    this.asks = [
      permissionView(asks),
      ...(uncheckedCover ? [quiet('This browser can’t check that no other page covers this window.')] : []),
    ];
  }

  /**
   * The step before anything else for an app this site does not list: its exact address, what a yes gives away, and a
   * tick, so that no run of clicks at one place gets through. Answers whether the person goes on.
   */
  unlistedApp(origin: string): Promise<boolean> {
    return new Promise((resolve) => {
      const sure = choices('checkbox', 'Before you continue', [
        { value: 'known', title: 'I know this app and who runs it' },
      ]);
      const go = (): void => {
        if (sure.chosen().length) return resolve(true);
        sure.element.querySelector('input')?.focus();
      };
      this.stage.show(
        'Coasys doesn’t know this app',
        node('p', origin, 'address host'),
        caution(bold('Nobody at Coasys checked it.'), ' If you sign in, it can do what it asks for, in your name.'),
        ...this.asks,
        paragraph('If a message or a link sent you here and you don’t know this app, stop.'),
        sure.element,
        actions(
          button('Continue', go, 'danger'),
          button('Stop', () => resolve(false)),
        ),
      );
    });
  }

  /** The screen of a request that was refused: it names nobody, because nobody was verified. */
  refused(): void {
    this.stage.above = undefined;
    this.message('Can’t sign in here', 'This page can’t ask you to sign in.');
  }

  /** Keep the request in this window. Only the final Sign in button settles the pick. */
  pick(
    list: HostList,
    onPick: (host: string) => void,
    options: { named?: string; note?: string; cancel?: () => void } = {},
  ): void {
    const { named, note, cancel } = options;
    const back = () => this.pick(list, onPick, options);
    const picker = nodePicker(list.options, list.canAdd, named);
    const consent = (host: string) => {
      const own = picker.own.find(({ url }) => url === host);
      const address = node('p', '', 'picked-address');
      if (own) address.append(bold(own.name), ' · ');
      address.append(host);
      const sign = button('Sign in', () => {
        sign.disabled = true;
        onPick(host);
      }, 'main');
      this.stage.show(
        `What can ${this.app} do?`,
        address,
        ...(host === named ? [quiet(`The app suggests this host.`)] : []),
        ...this.asks,
        actions(sign, button(`Back to hosts`, back, 'txt')),
      );
    };
    const add = () => this.typed(consent, back);
    const parts: HTMLElement[] = [];
    if (note) parts.push(quiet(note));
    if (!picker.own.length) {
      const why = list.why ?? 'none';
      const text = NO_HOSTS[why][list.canAdd ? 'phone' : 'computer'];
      parts.push(why === 'none' ? paragraph(bold(`No hosts yet. `), text) : caution(text));
    }
    const hasChoices = !!picker.own.length || !!named;
    const other = button(`Add another host`, add, hasChoices ? 'txt' : 'main');
    let forward = other;
    if (hasChoices) {
      parts.push(picker.element, other);
      forward = button('Continue', () => {
        const [host] = picker.chosen();
        if (host) consent(host);
        else picker.element.querySelector('input')?.focus();
      }, 'main');
    }
    if (!picker.hasLocal) {
      parts.push(node('p', `Want to run a host on your computer? Get Coasys Browser.`, 'local-tip'));
    }
    this.stage.show(
      'Where do you want to sign in?',
      ...parts,
      actions(forward, ...(cancel ? [button('Back to the app', cancel, 'txt')] : [])),
    );
  }

  /**
   * A host that does not know the person, in a browser that cannot add it: its invite link as a QR code for the phone.
   * Answers only what the person presses here; the window goes on by itself when the phone is done.
   */
  addOnPhone(address: string, link: string): Promise<'check' | 'back'> {
    return new Promise((resolve) => {
      const ways = node('ol');
      ways.append(
        step('Open the Coasys ID app, or ', bold('coasys.id'), ' in your phone’s browser.'),
        step('Tap ', bold('Add a device'), ' and scan this code.'),
        step('Check the address and add the host.'),
      );
      this.stage.show(
        'Add this host on your phone',
        beside(
          qrImage(link, 'QR code to add this host with your phone', 'L'),
          node('p', address, 'address host'),
          paragraph('It doesn’t know you yet.'),
          ways,
          status('Waiting for your phone…'),
          actions(
            button('Check now', () => resolve('check')),
            button('Back', () => resolve('back'), 'txt'),
          ),
        ),
      );
    });
  }

  /** A host that takes no one, or only by an invite link, would refuse the join: say so, and add nothing. */
  cannotJoin(host: string, signup: 'by_invite' | 'no_one'): Promise<void> {
    return new Promise((resolve) => {
      this.stage.show(
        'Can’t join this host',
        node('p', host, 'address host'),
        problem(signup === 'by_invite' ? JOIN_REFUSED.needsInvite : JOIN_REFUSED.closed),
        actions(button('Back', () => resolve(), 'main')),
      );
    });
  }

  /**
   * The step before a host that is not in the person's list: its whole address, what it means, and a tick, so that no
   * run of clicks at one place gets through. Answers whether the person goes on.
   */
  newHost(host: string, canAdd: boolean, signup?: SignupPolicy, uncheckedCover = false): Promise<boolean> {
    // A host of the person's own list that lost them is asked before this step (`signup`); a new host is not (see `cannotJoin`).
    if (signup === 'by_invite' || signup === 'no_one') return this.cannotJoin(host, signup).then(() => false);
    return new Promise((resolve) => {
      const sure = choices('checkbox', 'Before you continue', [
        { value: 'known', title: 'I know this address and who runs it' },
      ]);
      const go = (): void => {
        if (sure.chosen().length) return resolve(true);
        sure.element.querySelector('input')?.focus();
      };
      this.stage.show(
        canAdd ? 'Add a new host?' : 'This isn’t one of your hosts',
        node('p', host, 'address host'),
        ...(isPrivateAddress(host) ? [quiet('This address works only on a private network.')] : []),
        canAdd
          ? caution(bold('It becomes one of your devices.'), ' It can do everything in your name until you remove it.')
          : caution('Only your phone can add a host. If you continue, this host can see your ID.'),
        paragraph('If an app or a link sent you here and you don’t know this address, stop.'),
        ...(uncheckedCover ? [quiet('This browser can’t check that no other page covers this window.')] : []),
        sure.element,
        actions(
          button(canAdd ? `Add this host` : 'Continue', go, 'danger'),
          button('Stop', () => resolve(false)),
        ),
      );
    });
  }

  /** Never prefill an address. The frame still requires newHost for every unlisted destination. */
  private typed(consent: (host: string) => void, back: () => void, value = '', error = ''): void {
    const where = field(`Address of the host`, { inputMode: 'url', value });
    where.input.placeholder = 'home.example';
    const go = (): void => {
      if (!where.input.value.trim()) return where.input.focus();
      let host: string;
      try {
        host = hostUrl(where.input.value);
      } catch {
        return this.typed(consent, back, where.input.value, 'Enter a secure address, like home.example.');
      }
      consent(host);
    };
    this.stage.show(
      `Add a host`,
      paragraph(`Enter the address of the host you want to add.`),
      ...(error ? [problem(error)] : []),
      form('Continue', go, where.label),
      actions(button('Back', back, 'txt')),
    );
  }
}

const step = (...pieces: Piece[]): HTMLLIElement => {
  const element = node('li');
  element.append(...pieces);
  return element;
};
