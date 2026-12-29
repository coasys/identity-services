import { addHostedDevice, HostJoinError, type JoinStep } from '../hostJoin';
import { PhoneHosts } from '../hosts';
import { hostUrl } from '../hostUrl';
import { actions, field, form, linkTo, paragraph, problem, type Stage } from '../look/parts';
import type { MasterVault } from '../masterVault';
import type { PhoneRecord } from '../record';
import { ad4mExecutor } from '../session';
import { StoreRefused, type StoreClient } from '../store';
import { pageVisibility } from '../visibility';
import { Screen } from './connect';

// Even error messages can contain a URL, a signed payload or server-supplied text.
export function joinProblem(step: JoinStep, failure: unknown): string {
  const refused = failure instanceof StoreRefused;
  const timedOut = failure instanceof HostJoinError && failure.message === 'The host didn’t answer in time. Try again.';
  console.warn('Phone join failed', step, refused ? 'write refused' : timedOut ? 'timeout' : 'failed');
  if (refused) return 'Your change was refused. Check your list before you try again.';
  if (timedOut) return `The host didn’t answer in time. Check its address and try again.`;
  switch (step) {
    case 'contact':
      return failure instanceof HostJoinError
        ? `This host isn’t taking new people. Try another one.`
        : `Couldn’t reach the host. Check its address and your connection.`;
    case 'request':
      return `The host didn’t accept the request. Check its address and try again.`;
    case 'claim':
      return `Couldn’t check the reply from the host. Try again later.`;
    case 'verify':
      return `Couldn’t verify the reply from the host. Stop and check its address.`;
    case 'save':
      return 'Couldn’t confirm the change. Check your list before you try again.';
    case 'finish':
      return `Your change was saved, but the host didn’t finish connecting. Check your list.`;
    case 'prepare':
      return 'Couldn’t prepare the change on this phone. Try again later.';
  }
}

/** A QR opens a blank form. Neither the app nor the scanning URL supplies a destination. */
export async function addOnPhone(stage: Stage, vault: MasterVault, record: PhoneRecord, store: StoreClient) {
  const back = () => actions(linkTo('Back to your ID', '/me'));
  const current = await vault.load();
  if (!current || window.top !== window) {
    stage.show('Use your phone', paragraph(`Only the phone with your master key can add a host.`), back());
    return;
  }
  const scid = current.scid;
  const screen = new Screen(stage);
  const visible = pageVisibility();
  const hosts = new PhoneHosts(record, store, async () => (await vault.load())?.scid);
  function enter(error = '') {
    const where = field(`Address of the host`, { inputMode: 'url' });
    where.input.placeholder = 'home.example';
    let submitted = false;
    async function submit() {
      if (submitted) return;
      let address: string;
      try {
        address = hostUrl(where.input.value);
      } catch {
        return enter('Enter a secure address, like home.example.');
      }
      submitted = true;
      if (!(await screen.newHost(address, true, undefined, !visible))) return enter();
      stage.show('One moment', paragraph(`Adding the host…`));
      let step: JoinStep = 'prepare';
      try {
        if ((await vault.load())?.scid !== scid || (visible && !(await visible()))) {
          stage.show('Start again', paragraph('Open this page again on your phone.'), back());
          return;
        }
        step = 'contact';
        const host = ad4mExecutor(address);
        try {
          await addHostedDevice({
            vault, store, host, scid,
            onStep: (next) => { step = next; },
            onAdded: (added) => hosts.added(address, added),
          });
        } finally {
          host.close();
        }
        stage.show(`Added the host`, paragraph('Go back to your computer and check for new hosts.'), back());
      } catch (failure) {
        stage.show(`Couldn’t add the host`, problem(joinProblem(step, failure)), back());
      }
    }
    stage.show(`Add a host`, ...(error ? [problem(error)] : []), form('Continue', submit, where.label), back());
  }
  enter();
}
