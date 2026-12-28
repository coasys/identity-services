import { bold, node, paragraph } from './look/parts';
import { NODE } from './nodeTerm';
import './permissionView.css';

const writing = 'READ, CREATE on expression';
const spaces = 'READ, SUBSCRIBE, CREATE, UPDATE, DELETE on perspective';
const languages = 'READ, CREATE on language';
const known = 'READ on runtime.known_link_languages';

// Match whole entries from describeCapabilities, never a domain or action alone.
// In particular an extra verb or an "(only …)" restriction must stay visible.
const sentences = new Map<string, () => HTMLElement>([
  ['READ on agent', () => paragraph('See your name and picture.')],
  [writing, () => paragraph('Read and write in your spaces.')],
  [spaces, () => paragraph('Read your spaces, follow changes, and create, edit or ', bold('delete spaces'), '.')],
  [
    writing + '; ' + spaces,
    () => paragraph('Read and write in your spaces, follow changes, and create, edit or ', bold('delete spaces'), '.'),
  ],
  ['READ, CREATE, UPDATE on neighbourhood', () => paragraph('Join, share and update shared spaces.')],
  [languages, () => paragraph('See and create languages for sharing data.')],
  [known, () => paragraph(`See which languages your ${NODE} knows.`)],
  [
    languages + '; ' + known,
    () => paragraph(`See and create languages for sharing data, and see which ones your ${NODE} knows.`),
  ],
  [
    'READ, CREATE, PROMPT, TRANSCRIBE on artificial intelligence',
    () => paragraph(`Use the AI on your ${NODE}, create AI resources and transcribe calls.`),
  ],
]);

export function permissionView(asks: string): HTMLElement {
  const view = node('div', '', 'permissions');
  // The frame allows no semicolons in names. Combine only adjacent entries,
  // keeping the order (in particular, full access comes first).
  const entries = asks.split('; ');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const pair = sentences.get(entry + '; ' + entries[i + 1]);
    if (pair) {
      view.append(pair());
      i++;
    } else {
      view.append(sentences.get(entry)?.() ?? paragraph(`It asks for ${entry}.`));
    }
  }
  const details = node('details');
  details.append(node('summary', 'Details'), paragraph(node('code', asks)));
  view.append(details);
  return view;
}
