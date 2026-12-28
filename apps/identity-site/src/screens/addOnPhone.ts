import { addHostedDevice } from '../hostJoin';
import { PhoneHosts } from '../hosts';
import { hostUrl } from '../hostUrl';
import { actions, field, form, linkTo, paragraph, problem, type Stage } from '../look/parts';
import type { MasterVault } from '../masterVault';
import { NODE } from '../nodeTerm';
import type { PhoneRecord } from '../record';
import { ad4mExecutor } from '../session';
import type { StoreClient } from '../store';
import { pageVisibility } from '../visibility';
import { Screen } from './connect';

/** A QR opens a blank form. Neither the app nor the scanning URL supplies a destination. */
export async function addOnPhone(stage: Stage, vault: MasterVault, record: PhoneRecord, store: StoreClient) {
  const back = () => actions(linkTo('Back to your ID', '/me'));
  const current = await vault.load();
  if (!current || window.top !== window) {
    stage.show('Use your phone', paragraph(`Only the phone with your master key can add a ${NODE}.`), back());
    return;
  }
  const scid = current.scid;
  const screen = new Screen(stage);
  const visible = pageVisibility();
  const hosts = new PhoneHosts(record, store, async () => (await vault.load())?.scid);
  function enter(error = '') {
    const where = field(`Address of the ${NODE}`, { inputMode: 'url' });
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
      if (!(await screen.newHost(address, true, !visible))) return enter();
      stage.show('One moment', paragraph(`Adding the ${NODE}…`));
      try {
        if ((await vault.load())?.scid !== scid || (visible && !(await visible()))) {
          stage.show('Start again', paragraph('Open this page again on your phone.'), back());
          return;
        }
        const host = ad4mExecutor(address);
        try {
          await addHostedDevice({
            vault, store, host, scid,
            onAdded: (added) => hosts.added(address, added),
          });
        } finally {
          host.close();
        }
        stage.show(`Added the ${NODE}`, paragraph('Go back to your computer and check for new ' + NODE + 's.'), back());
      } catch {
        stage.show(`Couldn’t add the ${NODE}`, problem('Check your list before you try again.'), back());
      }
    }
    stage.show(`Add a ${NODE}`, ...(error ? [problem(error)] : []), form('Continue', submit, where.label), back());
  }
  enter();
}
