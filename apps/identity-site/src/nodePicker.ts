import { ADD_ROUTE } from './addRoute';
import './nodePicker.css';
import type { HostOption } from './hosts';
import { hostUrl } from './hostUrl';
import { choices, node, picture } from './look/parts';
import { NODE } from './nodeTerm';
import { qrDataUri } from './qr';

function lastUse(ms?: number): string {
  if (!ms || !Number.isFinite(new Date(ms).getTime())) return 'Not used yet in this browser';
  const date = new Date(ms);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'Last used today';
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Last used yesterday';
  return 'Last used ' + date.toLocaleDateString();
}

/** The list already puts the most recently used first. On a phone put remote machines before loopback. */
export function nodePicker(options: HostOption[], phone: boolean, named?: string) {
  const own = options.map((option) => ({ ...option, url: hostUrl(option.url) }));
  if (phone) own.sort((a, b) => Number(a.onlyThere) - Number(b.onlyThere));
  const first = own.find(({ url }) => url === named) ?? own[0];
  const cards = own.map((option) => ({
    value: option.url,
    title: option.name,
    details: [
      option.onlyThere ? (phone ? 'On this phone' : 'On this computer') : 'On another machine',
      option.url,
      lastUse(option.lastUsed),
      option.url === named ? `The app suggests this ${NODE}.` : '',
    ],
    chosen: option === first,
  }));
  if (named && !own.some(({ url }) => url === named)) {
    cards.push({
      value: named,
      title: `The app suggests this ${NODE}.`,
      details: ['It is not in your list.', named],
      chosen: false,
    });
  }
  const picker = choices('radio', `Your ${NODE}s`, cards);
  picker.element.classList.add('node-picker');
  picker.element.querySelectorAll('label').forEach((label, index) => {
    const local = own[index]?.onlyThere;
    label.prepend(picture(local ? (phone ? 'phone' : 'laptop') : 'server', 29));
  });
  return { ...picker, own, hasLocal: own.some(({ onlyThere }) => onlyThere) };
}

/** A public page only. No app, address, request data, or authorization travels in the code. */
export function addCode(): HTMLImageElement {
  const url = location.origin + ADD_ROUTE;
  const code = node('img', '', 'qr add-code');
  code.alt = `Open ${url} on your phone`;
  code.src = qrDataUri(url);
  return code;
}
