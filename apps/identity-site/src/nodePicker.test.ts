import { expect, it } from 'vitest';
import { nodePicker } from './nodePicker';

const local = { name: 'Laptop', url: 'http://127.0.0.1:12000', address: '127.0.0.1:12000', onlyThere: true };
const remote = { name: 'Home', url: 'https://home.example', address: 'home.example', onlyThere: false };

it('shows the loopback address and when this browser last used it', () => {
  const view = nodePicker([{ ...local, lastUsed: Date.now() }], false);
  expect(view.element.textContent).toContain('On this computer');
  expect(view.element.textContent).toContain('Last used today');
  expect(view.chosen()).toEqual([local.url]);
});

it('shows a remote machine alone, without selecting it if suggested', () => {
  const view = nodePicker([remote], false, remote.url);
  expect(view.element.textContent).toContain('On another machine');
  expect(view.element.textContent).toContain('The app suggests');
  expect(view.chosen()).toEqual([]);
});

it('puts a remote machine first on the phone but keeps desktop recency order', () => {
  expect(nodePicker([local, remote], true).chosen()).toEqual([remote.url]);
  expect(nodePicker([local, remote], false).chosen()).toEqual([local.url]);
});
