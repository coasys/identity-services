import { type HostList, type HostOption, type NoHosts, shownAddress } from '../hosts';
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
  problem,
  quiet,
  type Stage,
  status,
} from '../look/parts';
import { JOIN_REFUSED, type SignupPolicy } from '../session';
import { LINK_ROUTE, qrImage, USE_HERE } from './computer';
import { openApp, steps } from './openApp';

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
      paragraph(`It asks for ${asks}.`),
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

  private ask(...parts: HTMLElement[]): void {
    this.stage.show(`Sign in to ${this.app}?`, ...this.asks, ...parts);
  }

  /**
   * The person's go-ahead, with their own hosts to pick from; the first is picked already. One host is shown too, so
   * the person sees where they sign in. A typed address is the way out. `named` is the host an app's message
   * names: one of their own is picked already, and any other one is shown as what it is, and never picked for them. The
   * answer is what `hostUrl` made of the address, which is also what the person read. `first` is the host
   * this build offers to a person who has none. `note` says
   * why the picker comes where the person did not expect it (the silent sign-in at the app's host failed).
   */
  pick(
    list: HostList,
    onPick: (host: string) => void,
    { named, suggested = '', note, first: offered }: { named?: string; suggested?: string; note?: string; first?: string } = {},
  ): void {
    const typed = (text = '') => this.typed(onPick, suggested, text);
    const other = button('Use another address', () => typed(), 'txt');
    const own = list.options.map((option) => ({ ...option, url: hostUrl(option.url) }));
    const foreign = named !== undefined && !own.some(({ url }) => url === named) ? named : undefined;
    // Only for a person with no host at all: the one host this build names. It is new to them, and takes the step for one.
    const trial = offered && list.why === 'none' && !own.length ? hostUrl(offered) : undefined;
    if (!own.length && !foreign && !trial) {
      const text = NO_HOSTS[list.why ?? 'none'][list.canAdd ? 'phone' : 'computer'];
      // On the phone, with no host at all, and where nothing better is known, the address is the next step.
      if (list.canAdd || list.why === 'failed' || list.why === 'none') typed(text);
      else this.ask(caution(text), actions(other));
      return;
    }
    const first = own.some(({ url }) => url === named) ? named : (own[0]?.url ?? (foreign ? undefined : trial));
    const picker = choices('radio', own.length ? 'Your hosts' : 'Hosts', [
      ...own.map((option) => ({
        value: option.url,
        title: option.name,
        details: detailsOf(option),
        chosen: option.url === first,
      })),
      ...(trial && trial !== foreign
        ? [
            {
              value: trial,
              title: shownAddress(trial),
              details: ['Coasys’ own host for trying'],
              chosen: trial === first,
            },
          ]
        : []),
      ...(foreign
        ? [{ value: foreign, title: foreign, details: ['Suggested by the app. It isn’t one of your hosts.'] }]
        : []),
    ]);
    const go = button(
      'Sign in',
      () => {
        const [chosen] = picker.chosen();
        if (!chosen) return picker.element.querySelector('input')?.focus();
        go.disabled = true;
        onPick(chosen);
      },
      'main',
    );
    this.ask(
      ...(note ? [caution(note)] : []),
      own.length || !trial
        ? quiet(own.length === 1 && !foreign ? 'You’ll sign in to this host.' : 'Choose a host to sign in to.')
        : paragraph('You have no host yet. Choose one to sign in to.'),
      picker.element,
      actions(go, other),
    );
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
  newHost(host: string, canAdd: boolean, signup?: SignupPolicy): Promise<boolean> {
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
          : caution('This browser can’t add a host by itself. If you continue, this host can see your ID.'),
        paragraph('If an app or a link sent you here and you don’t know this address, stop.'),
        sure.element,
        actions(
          button(canAdd ? 'Add this host' : 'Continue', go, 'danger'),
          button('Stop', () => resolve(false)),
        ),
      );
    });
  }

  /**
   * A host that does not know the person, in a browser that cannot add it: its invite link as a QR code for the phone, or
   * as a button where the app is on this very phone (`app`, the link that opens it).
   * Answers only what the person presses here; the window goes on by itself when the host is added.
   */
  addOnPhone(address: string, link: string, app?: string): Promise<'check' | 'back'> {
    return new Promise((resolve) => {
      const check = button('Check now', () => resolve('check'));
      const back = button('Back', () => resolve('back'), 'txt');
      const host = [node('p', address, 'address host'), paragraph('It doesn’t know you yet.')];
      if (app) {
        const { link: open, missing } = openApp(app);
        this.stage.show(
          'Add this host in the app',
          ...host,
          steps(['Open the app, check the address and add the host.'], ['Come back to this browser.']),
          actions(open),
          missing,
          status('Waiting for the app…'),
          actions(
            check,
            button('Show a QR code', () => void this.addOnPhone(address, link).then(resolve), 'txt'),
            back,
          ),
        );
        return;
      }
      this.stage.show(
        'Add this host on your phone',
        beside(
          qrImage(link, 'QR code to add this host with your phone', 'L'),
          ...host,
          steps(
            ['Open the Coasys ID app, or ', bold('coasys.id'), ' in your phone’s browser.'],
            ['Tap ', bold('Add a device'), ' and scan this code.'],
            ['Check the address and add the host.'],
          ),
          status('Waiting for your phone…'),
          actions(check, back),
        ),
      );
    });
  }

  /** The go-ahead with a field for the host's address. */
  private typed(onPick: (host: string) => void, suggested: string, text = '', error = ''): void {
    const where = field('Host address', { inputMode: 'url', value: suggested });
    where.input.placeholder = 'host.example';
    let gone = false;
    const go = (): void => {
      if (gone) return;
      if (!where.input.value.trim()) return where.input.focus();
      let host: string;
      try {
        host = hostUrl(where.input.value);
      } catch {
        return this.typed(onPick, where.input.value, text, 'Enter a host address, like host.example.');
      }
      gone = true;
      onPick(host);
    };
    this.ask(...(text ? [caution(text)] : []), ...(error ? [problem(error)] : []), form('Sign in', go, where.label));
  }
}

const detailsOf = ({ address, onlyThere }: HostOption): string[] => [
  address,
  onlyThere ? 'Works only on the computer that runs it.' : '',
];
