import type { BrowserKeyVault, LinkedKey } from '../browserKey';
import { linkStatus } from '../browserKey';
import { type Device, type Devices, devicesOf, liveKeysOf, removeKey } from '../browsers';
import { LIST_WAIT_MS, shownAddress, within } from '../hosts';
import { hostUrl } from '../hostUrl';
import { checkFile, entriesOf, fileName, fileOf, type LogEntry, pictureOf } from '../keyLog';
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
  why,
} from '../look/parts';
import { paintStrand } from '../look/strand';
import type { MasterVault } from '../masterVault';
import { type Listed, type PhoneRecord, readAsLinked, RecordClosed, type RecordVault, shownName } from '../record';
import { heldId } from '../erase';
import { INVITE_ROUTE, inviteLink, ownInvite } from '../inviteLink';
import type { ServerName } from '../restoreProblem';
import { type StoreClient, UnknownId } from '../store';
import { type AddBotOver, runAddBot } from './addBot';
import { LINK_ROUTE, USE_HERE } from './computer';
import { runRemove, showUnknownId, storeKnows } from './remove';

export interface MePageDeps {
  stage: Stage;
  vault: MasterVault;
  linked: BrowserKeyVault;
  state: RecordVault;
  store: StoreClient;
  record: Pick<PhoneRecord, 'sync' | 'note' | 'noteLog' | 'ownKey'>;
  /** The apps of this build, origin to name. */
  apps: Record<string, string>;
  /** The server this build keeps IDs on, for the screen of an ID it does not know. */
  server: ServerName;
  /** The origin of this site, whose invite links "Add a host" takes. */
  site: string;
  /** A host to offer as an example, where the build names one. */
  exampleHost?: string;
  /** Opens another page of the site. */
  go?: (path: string) => void;
  storage?: Storage;
  /** Told when the ID was removed from this browser. */
  onRemoved: () => void;
  /** Opens on the removal. */
  removing?: boolean;
  /** What to do when the person keeps the ID; by default this page shows it. */
  onKeep?: () => void;
  /** Hands a file to the browser's downloads. */
  download?: (name: string, text: string) => void;
  /** What "Add a bot" takes from the browser; by default the real one. */
  bots?: AddBotOver;
}

const REMOVE_TEXT = 'Remove this ID from this phone';

/** The lines of a long log that show before the person asks for the rest. */
const LINES = 8;

/** What the page knows after one look at the store. */
interface Seen {
  scid: string;
  /** This browser holds the master key; else it is a linked one, which only reads. */
  phone: boolean;
  devices: Devices;
  entries: LogEntry[];
  /** What the person must know about their list. */
  trouble: HTMLElement[];
}

const dated = (device: Device): string =>
  device.addedAt
    ? `Added ${new Date(device.addedAt * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })}`
    : '';
const nameOf = (device: Device): string => device.name ?? `${device.bot ? 'A bot' : device.browser ? 'A browser' : 'A device'} (${device.id})`;

/**
 * `/me`, a person's own page: what counts as them, by name, and their key log. On the phone, which holds the
 * master key, they add and remove devices here. A linked browser shows the same and changes nothing but its
 * own link. The key log says which keys there are, the private record says what they are called: when that
 * cannot be read the keys are listed without names, because Remove must always work.
 */
export async function runMePage(deps: MePageDeps): Promise<void> {
  const { stage, vault, store, record } = deps;
  let all = false;
  /** Takes the ID out of this browser. */
  const remove = (): void => void runRemove({ ...deps, onKeep: deps.onKeep ?? (() => void look()) });

  /** The store does not know this ID: the one way on is to remove it here. */
  const removeUnknown = (): void =>
    void runRemove({ ...deps, unknown: true, onKeep: deps.onKeep ?? (() => void look()) });

  const look = async (note?: string): Promise<void> => {
    stage.wait('Your Coasys ID', 'Loading your devices…');
    try {
      const sealed = await vault.load();
      if (sealed) return show(await seenAsPhone(sealed.scid, sealed.index), note);
      const link = await linkStatus(deps.linked, store);
      if (link.state === 'linked') return show(await seenAsLinked(link.key), note);
      stage.show(
        'Removed from this browser',
        paragraph('If this browser is still on your list of devices, remove it there on your phone.'),
        actions(linkTo(USE_HERE, LINK_ROUTE, 'main')),
      );
    } catch (failure) {
      if (failure instanceof LockedOut) return lockedOut();
      if (failure instanceof UnknownId) return showUnknownId(stage, deps.server, button('Remove it', removeUnknown, 'main'));
      stage.show(
        'Your Coasys ID',
        problem(reasonOf(failure)),
        actions(
          button('Try again', () => look(), 'main'),
          button(REMOVE_TEXT, remove, 'txt away'),
        ),
      );
    }
  };

  const lockedOut = (): void =>
    stage.show(
      'This browser no longer holds your ID',
      paragraph('Your master key was replaced with your recovery phrase on another device.'),
      actions(linkTo('Restore my ID', '/restore', 'main'), button(REMOVE_TEXT, remove, 'txt away')),
    );

  // ---- What there is.

  const seenAsPhone = async (scid: string, index: number): Promise<Seen> => {
    let listed: Listed | undefined;
    let trouble: HTMLElement[] = [];
    try {
      // The list first: it may add this browser's own key, which the key log then shows.
      listed = await within(LIST_WAIT_MS, record.sync());
      if (!listed.recoverable) {
        trouble = [
          caution('Your recovery phrase can’t open this list yet. Enter it once to fix that.'),
          actions(linkTo('Enter recovery phrase', '/restore#list')),
        ];
      }
    } catch (failure) {
      trouble =
        failure instanceof RecordClosed
          ? [
              problem('Enter your recovery phrase once to see the names of your devices.'),
              actions(linkTo('Enter recovery phrase', '/restore#list')),
            ]
          : [problem('The names didn’t load.'), actions(button('Try again', () => look()))];
    }
    const own = await record.ownKey();
    return seen(scid, true, listed, own, trouble, index);
  };

  const seenAsLinked = async (key: LinkedKey): Promise<Seen> => {
    let listed: Listed | undefined;
    let trouble: HTMLElement[] = [];
    try {
      listed = await within(LIST_WAIT_MS, readAsLinked({ state: deps.state, store, vault: deps.linked }, key));
    } catch {
      trouble = [problem('The names didn’t load. Open coasys.id on your phone, then try again here.')];
    }
    return seen(key.scid, false, listed, key.signMultikey, trouble);
  };

  const seen = async (
    scid: string,
    phone: boolean,
    listed: Listed | undefined,
    ownSign: string | undefined,
    trouble: HTMLElement[],
    index?: number,
  ): Promise<Seen> => {
    const { events, appendedAt } = await store.datedEvents(scid);
    const { keys, masters } = await liveKeysOf(events, appendedAt);
    // Read by the core from the log: a page with an older key must not look as if it could change anything.
    if (index !== undefined && masters - 1 !== index) throw new LockedOut();
    const devices = devicesOf(keys, listed, ownSign);
    const names = new Map(
      [...devices.hosts, ...devices.browsers, ...devices.others, ...devices.bots].map((device) => [
        device.id,
        device.own ? (phone ? 'this phone' : 'this browser') : device.name,
      ]),
    );
    const entries = entriesOf(
      events,
      appendedAt,
      (id, mark) => names.get(id) ?? { bot: 'a bot', browser: 'a browser', device: 'a device' }[mark],
    );
    return { scid, phone, devices, entries, trouble };
  };

  // ---- The page.

  const show = (now: Seen, note?: string): void => {
    const { phone, devices, entries, trouble } = now;
    const left = node('section');
    const every = [...devices.browsers.filter((d) => d.own), ...devices.hosts, ...devices.browsers, ...devices.others, ...devices.bots];
    const lines = [...new Set(every)].map((device) => ({
      icon: device.own
        ? phone
          ? ('phone' as const)
          : ('laptop' as const)
        : device.bot
          ? ('bot' as const)
          : pictureOf(device.name ?? '', device.browser),
      counts: !device.bot,
      title: device.own ? (phone ? 'This phone' : 'This browser') : nameOf(device),
      details: device.own
        ? [phone ? 'Has your master key' : 'Can sign in to apps']
        : [device.bot ? 'Your bot' : device.url ? shownAddress(device.url) : device.needsAddress ? 'Address missing' : ''],
      onOpen: phone || device.own ? () => (device.own ? here(now) : open(device)) : undefined,
    }));
    // A phone that could not add its own entry yet still is the one that holds the key.
    if (phone && !every.some((device) => device.own)) {
      lines.unshift({
        icon: 'phone',
        counts: true,
        title: 'This phone',
        details: ['Has your master key'],
        onOpen: () => here(now),
      });
    }
    left.append(
      node('h2', 'Your devices'),
      items(...lines),
      phone
        ? actions(linkTo('Add a device', '/d', 'main'), button('Add a host', () => addHost()), button('Add a bot', addBot))
        : quiet('To add or remove a device, use your phone.'),
      node('h2', 'Keep it safe'),
      items(
        phone
          ? {
              icon: 'paper',
              title: 'Recovery phrase',
              details: ['Only on paper'],
              onOpen: paper,
            }
          : { icon: 'paper', title: 'Recovery phrase', details: ['Only on paper'] },
        {
          icon: 'save',
          title: 'Save my key log',

          onOpen: () => save(now.scid),
        },
      ),
      actions(...Object.entries(deps.apps).map(([origin, name]) => linkTo(`Open ${name}`, origin))),
    );
    const right = node('section');
    const log = strand(entries);
    right.append(node('h2', 'Your key log'), log.element);
    right.append(actions(linkTo('How does the log work?', '/how-it-works', 'txt')));
    const columns = node('div', '', 'columns');
    columns.append(left, right);
    const said = note ? status(note) : undefined;
    stage.show('Your Coasys ID', identity(now.scid), ...(said ? [said] : []), ...trouble, columns);
    log.paint();
  };

  const strand = (entries: LogEntry[]) => {
    const element = node('div');
    const paint = (): void => {
      const from = all ? 0 : Math.max(0, entries.length - LINES);
      const shown = entries.slice(from);
      const list = node('ol', '', 'strand');
      list.reversed = true;
      list.append(
        ...[...shown].reverse().map(({ title, detail }) => {
          const line = node('div', '', 'line');
          line.append(node('strong', title), node('span', detail));
          const item = node('li');
          item.append(line);
          return item;
        }),
      );
      element.replaceChildren(list);
      if (from) {
        element.append(
          actions(
            button(
              `Show all ${entries.length} entries`,
              () => {
                all = true;
                paint();
              },
              'txt',
            ),
          ),
        );
      }
      const draw = () => paintStrand(list, shown);
      draw();
      // The rings have another size on a narrow screen.
      const narrow = matchMedia('(width < 900px)');
      narrow.addEventListener('change', draw);
    };
    return { element, paint };
  };

  const here = (now: Seen): void => {
    if (now.phone) {
      stage.show(
        'This phone',
        paragraph('It has your master key.'),
        why(
          bold('New phone, or this one is lost?'),
          ' Open coasys.id on the other phone and choose “I already have one”.',
        ),
        actions(
          button('Back', () => look()),
          button(REMOVE_TEXT, remove, 'txt away'),
        ),
      );
      return;
    }
    remove();
  };

  const paper = (): void =>
    stage.show(
      'Your recovery phrase',
      paragraph('It’s only on your paper. It can’t be shown again.'),
      caution('If you lose the paper and this phone, your ID is gone.'),
      actions(
        button('Back', () => look()),
        linkTo('Replace master key', '/restore#change', 'txt'),
      ),
    );

  // ---- Another host.

  /** Takes an address, or an invite link of this site, to `/invite`: only that page dials a host, and it asks first. */
  const addHost = (error?: string, typed = ''): void => {
    const where = field('Host address', { inputMode: 'url', value: typed });
    where.input.placeholder = 'host.example';
    const { exampleHost } = deps;
    const next = (): void => {
      const text = where.input.value;
      if (!text.trim()) return where.input.focus();
      let invite = ownInvite(text, deps.site);
      try {
        invite ??= { host: hostUrl(text) };
      } catch {
        return addHost('Enter a host address, like host.example.', text);
      }
      (deps.go ?? ((path) => window.location.assign(path)))(inviteLink(INVITE_ROUTE, invite));
    };
    stage.show(
      'Add a host',
      paragraph('Enter its address or paste an invite link. You confirm the host on the next page.'),
      ...(error ? [problem(error)] : []),
      form('Continue', next, where.label),
      actions(
        ...(exampleHost
          ? [
              button(
                `Use ${exampleHost}`,
                () => {
                  where.input.value = exampleHost;
                  where.input.focus();
                },
                'txt',
              ),
            ]
          : []),
        linkTo('Scan a code', '/d', 'txt'),
        button('Back', () => look(), 'txt'),
      ),
    );
  };

  // ---- One device.

  const addBot = (): void => runAddBot({ ...deps.bots, stage, vault, store, record, onDone: () => void look() });

  const openBot = (device: Device): void =>
    stage.show(
      nameOf(device),
      quiet(['Your bot', dated(device)].filter(Boolean).join(' · ')),
      paragraph('Once removed, it no longer writes as your bot. It loses its key and starts over as somebody new.'),
      why('What it wrote before stays, marked as your bot’s.'),
      actions(
        button('Remove it', () => removeDevice(device), 'danger'),
        button('Keep it', () => look()),
      ),
    );

  const open = (device: Device): void => {
    if (device.bot) return openBot(device);
    const host = !!device.url || device.needsAddress;
    stage.show(
      nameOf(device),
      quiet([device.url && shownAddress(device.url), dated(device)].filter(Boolean).join(' · ')),
      paragraph(
        device.browser
          ? 'Once removed, it can’t sign in as you.'
          : 'Once removed, it can’t do everything in your name. It stops working for you until you add it again.',
      ),
      why('Apps on it can take several minutes to sign out.'),
      actions(
        button('Remove it', () => removeDevice(device), 'danger'),
        ...(host ? [button(device.url ? 'Change its address' : 'Add its address', () => address(device))] : []),
        button('Keep it', () => look(), host ? 'txt' : 'plain'),
      ),
    );
  };

  const address = (device: Device, error?: string, typed = { url: device.url, name: device.name }): void => {
    const where = field('Address', { inputMode: 'url', value: typed.url });
    const called = field('Name', { value: typed.name });
    called.input.maxLength = 64;
    const save = async (): Promise<void> => {
      const again = { url: where.input.value, name: called.input.value };
      let url: string;
      try {
        url = hostUrl(where.input.value);
      } catch {
        return address(device, 'Enter a host address, like host.example.', again);
      }
      stage.wait('Saving');
      const name = shownName(called.input.value) || new URL(url).host;
      try {
        await record.note(device.sign, { type: 'host', name, kind: device.kind ?? 'server', address: url });
      } catch (failure) {
        return address(device, reasonOf(failure), again);
      }
      await look();
    };
    stage.show(
      nameOf(device),

      ...(error ? [problem(error)] : []),
      form('Save', save, where.label, called.label),
      actions(button('Back', () => look(), 'txt')),
    );
  };

  const removeDevice = async (device: Device): Promise<void> => {
    stage.wait('Removing');
    try {
      const sealed = await vault.load();
      if (!sealed) throw new Error('There is no key in this browser.');
      const events = await removeKey({ vault, store }, sealed.scid, device.id);
      // The key is gone at the store already. `look` seals the record again, without it.
      await record.noteLog(events).catch(() => undefined);
    } catch (failure) {
      stage.show(
        'Couldn’t remove it',
        problem(reasonOf(failure)),
        actions(
          button('Try again', () => removeDevice(device), 'main'),
          button('Back', () => look()),
        ),
      );
      return;
    }
    await look(`${nameOf(device)} was removed.`);
  };

  // ---- The person's own copy of the log.

  const save = (scid: string, error?: string): void => {
    const write = async (): Promise<void> => {
      try {
        const kept = await deps.state.load();
        const { pages } = await store.datedEvents(scid);
        const text = await fileOf(scid, pages, kept?.scid === scid ? kept.marks : undefined);
        (deps.download ?? download)(fileName(scid), text);
      } catch (failure) {
        return save(scid, reasonOf(failure));
      }
      check(scid, quiet('Your browser saved the file.'));
    };
    stage.show(
      'Save my key log',
      paragraph(
        'It proves your ID’s history up to today. Keep it somewhere safe.',
      ),
      quiet('It contains no secrets and can’t restore your ID yet.'),
      ...(error ? [problem(error)] : []),
      actions(
        button('Save the file', write, 'main'),
        button('Check a file I saved', () => check(scid), 'txt'),
        button('Back', () => look(), 'txt'),
      ),
    );
  };

  const check = (scid: string, result?: HTMLElement): void => {
    const file = field('Your saved file');
    const input = file.input as HTMLInputElement;
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', () => {
      const [picked] = input.files ?? [];
      if (picked) void read(picked);
    });
    const read = async (picked: File): Promise<void> => {
      try {
        const { lines, time, storeTrusted } = await checkFile(await picked.text(), scid, store.storeKey);
        const until = new Date(time * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        const holds = ` It has ${lines} ${lines === 1 ? 'line' : 'lines'} and proves your log up to ${until}.`;
        check(
          scid,
          storeTrusted
            ? why(bold('This file is good.'), holds)
            : caution(
                bold('Signed by a service this page doesn’t recognise.'),
                ' The lines fit together, but nobody known says that they are all.',
              ),
        );
      } catch (failure) {
        check(scid, problem(reasonOf(failure)));
      }
    };
    stage.show(
      'Check your file',
      paragraph('This page checks every signature. The file stays on this device.'),
      ...(result ? [result] : []),
      file.label,
      actions(
        button('Done', () => look(), 'main'),
        button('Save it again', () => save(scid), 'txt'),
      ),
    );
    if (result && !result.role) result.setAttribute('role', 'status');
  };

  if (deps.removing) {
    // Also the way from `/create`, where an ID the store does not know is only to be removed.
    const scid = await heldId(deps);
    if (!scid || (await storeKnows(store, scid))) remove();
    // The erase always waits for a press: a reload or a link to this address must not remove a key by itself.
    else showUnknownId(stage, deps.server, button('Remove it', removeUnknown, 'main'));
  } else await look();
}

/** The key in this browser is an older one: the identity's key was changed somewhere else. */
class LockedOut extends Error {}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = node('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
