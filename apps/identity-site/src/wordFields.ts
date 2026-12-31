import { button, node, status } from './look/parts';
import { closest, startingWith, wordList } from './wordList';

/**
 * The twelve numbered fields of a recovery phrase, with words of the list to tap while one is typed. The words are in
 * these inputs and nowhere else: nothing here stores, logs or sends them, and `clear` empties them.
 *
 * The page never acts for the person: a field holds what they typed, tapped or pasted, and nothing else. The focus
 * moves only when they ask, with the key for next or a space, and to the field a failed send names (`unfinished`).
 * It never moves, and the keyboard never closes, because a word is complete or all twelve are in.
 */
export interface WordFields {
  element: HTMLElement;
  /** What the fields hold, in order; an empty field is an empty string. */
  words(): string[];
  clear(): void;
  /** What keeps the phrase from being sent, with its field focused; `undefined` when all twelve are list words. */
  unfinished(): string | undefined;
}

const COUNT = 12;

const lettersIn = (text: string): string[] => text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
const isWord = (text: string): boolean => wordList().includes(text);

export function wordFields({ onChange, onSend }: { onChange: () => void; onSend: () => void }): WordFields {
  const element = node('div', '', 'phrase');
  const grid = node('div', '', 'phrase-grid');
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Recovery phrase');
  /** Read out when it changes: a word that the list lacks, or a paste that did not fit. */
  const alert = node('p', '', 'problem');
  alert.setAttribute('role', 'alert');
  const count = status(`0 of ${COUNT} words`);
  count.classList.add('small');
  /** Read out when the twelfth word is in. It takes no focus: that would close the keyboard. */
  const complete = node('p', '', 'unseen');
  complete.setAttribute('aria-live', 'polite');

  const bar = node('div', '', 'suggest');
  bar.setAttribute('role', 'group');
  const hint = node('p');
  hint.setAttribute('aria-hidden', 'true');
  const offered = node('div');
  bar.append(hint, offered);
  bar.hidden = true;
  // A tap on a word must not take the focus: the keyboard would close and the bar move before the click.
  bar.addEventListener('mousedown', (event) => event.preventDefault());

  const inputs: HTMLInputElement[] = [];

  const update = (): void => {
    const known = inputs.filter((input) => isWord(input.value)).length;
    count.textContent = `${known} of ${COUNT} words`;
    const all = known === COUNT ? `All ${COUNT} words are in.` : '';
    if (complete.textContent !== all) complete.textContent = all;
  };

  /** Marks the field, or unmarks it, and says so where it is wrong. */
  const mark = (at: number, wrong: boolean): void => {
    const input = inputs[at];
    // ui-copy-ignore
    if (wrong) input.setAttribute('aria-invalid', 'true');
    // ui-copy-ignore
    else input.removeAttribute('aria-invalid');
    // ui-copy-ignore
    const bad = inputs.flatMap((each, i) => (each.hasAttribute('aria-invalid') ? [i] : []));
    const said = bad.map((i) => notListed(i)).join(' ');
    if (alert.textContent !== said) alert.textContent = said;
  };

  const notListed = (at: number): string => {
    const near = closest(inputs[at].value);
    return `Word ${at + 1} isn’t in the list.${near ? ` Did you mean “${near}”?` : ' Check your paper.'}`;
  };

  const hide = (): void => {
    bar.hidden = true;
    offered.replaceChildren();
  };

  /** The words to tap for what field `at` holds. */
  const offer = (at: number): void => {
    const text = inputs[at].value;
    let found = startingWith(text);
    const wrong = text !== '' && !found.length;
    mark(at, wrong);
    const near = wrong ? closest(text) : undefined;
    if (near) found = [near];
    // A whole word that is the only one offered needs no tap.
    if (!text || (!found.length && !wrong) || (found.length === 1 && found[0] === text)) return hide();
    hint.textContent = wrong ? (near ? 'Not in the list. Did you mean' : 'Not in the list') : '';
    hint.hidden = !wrong;
    offered.replaceChildren(...found.map((word) => button(word, () => take(at, word))));
    bar.setAttribute('aria-label', `Suggestions for word ${at + 1}`);
    inputs[at].parentElement!.after(bar);
    bar.hidden = false;
    place(inputs[at]);
  };

  /** Puts the tapped `word` in field `at`. The focus stays where the person is: a tap keeps it in the field. */
  const take = (at: number, word: string): void => {
    // A keyboard user who went into the bar goes back to the field, not to nowhere when the bar goes.
    const fromBar = bar.contains(document.activeElement);
    inputs[at].value = word;
    mark(at, false);
    hide();
    update();
    onChange();
    if (fromBar) inputs[at].focus();
  };

  /** The key for next: the field after `at`. The last one sends twelve list words, and does nothing else. */
  const next = (at: number): void => {
    if (at < COUNT - 1) inputs[at + 1].focus();
    else if (inputs.every((each) => isWord(each.value))) onSend();
  };

  /** Several words at once: a paste into any field. Twelve start at the first. The focus stays where it is. */
  const spread = (at: number, tokens: string[]): void => {
    if (tokens.length > COUNT) {
      inputs[at].value = '';
      update();
      alert.textContent = `That is ${tokens.length} words. Paste exactly ${COUNT}.`;
      return;
    }
    const first = Math.min(at, COUNT - tokens.length);
    tokens.forEach((token, i) => (inputs[first + i].value = token));
    tokens.forEach((_, i) => mark(first + i, !isWord(inputs[first + i].value)));
    hide();
    update();
    onChange();
  };

  const typed = (at: number): void => {
    const input = inputs[at];
    const raw = input.value;
    const tokens = lettersIn(raw);
    if (tokens.length > 1) return spread(at, tokens);
    const text = tokens[0] ?? '';
    if (text !== raw) input.value = text;
    onChange();
    update();
    offer(at);
    // A space that a phone's keyboard puts in the field: the person pressed it, as the key for next.
    if (text && /\s$/.test(raw) && at < COUNT - 1) inputs[at + 1].focus();
  };

  /** Marks what a field holds once the person is elsewhere. It stays as they left it. */
  const leave = (at: number): void => {
    if (inputs[at].value) mark(at, !isWord(inputs[at].value));
    update();
  };

  for (let i = 0; i < COUNT; i++) {
    const label = node('label', '', 'word');
    const number = node('span', String(i + 1));
    number.setAttribute('aria-hidden', 'true');
    const input = node('input');
    input.type = 'text';
    input.setAttribute('aria-label', `Word ${i + 1}`);
    // Nothing of a phrase goes to the browser's memory, its suggestions or a password manager.
    for (const [name, value] of [
      ['autocomplete', 'off'],
      ['autocapitalize', 'none'],
      ['autocorrect', 'off'],
      ['spellcheck', 'false'],
      ['enterkeyhint', i === COUNT - 1 ? 'done' : 'next'],
      ['data-1p-ignore', ''],
      ['data-lpignore', 'true'],
    ])
      input.setAttribute(name, value);
    input.addEventListener('input', () => typed(i));
    input.addEventListener('paste', (event) => {
      const tokens = lettersIn(event.clipboardData?.getData('text') ?? '');
      if (tokens.length < 2) return;
      event.preventDefault();
      spread(i, tokens);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      // Enter would send the form from any field; a space has no place in a word.
      event.preventDefault();
      if (event.key === 'Enter') next(i);
      else if (input.value && i < COUNT - 1) inputs[i + 1].focus();
    });
    input.addEventListener('focus', () => {
      // What is typed in a filled field takes the place of the word there.
      if (input.value) input.select();
      offer(i);
      if (isWord(input.value)) hide();
    });
    input.addEventListener('blur', (event) => {
      if (event.relatedTarget instanceof Node && bar.contains(event.relatedTarget)) return;
      leave(i);
      hide();
    });
    inputs.push(input);
    label.append(number, input);
    grid.append(label);
  }
  bar.addEventListener('focusout', (event) => {
    const to = event.relatedTarget;
    if (to instanceof Node && (bar.contains(to) || inputs.includes(to as HTMLInputElement))) return;
    hide();
  });

  /** Keeps the bar just above the keyboard, and the field that is typed in above the bar. */
  const place = (input: HTMLInputElement): void => {
    const view = window.visualViewport;
    if (!view) return;
    bar.style.setProperty('bottom', `${Math.max(0, window.innerHeight - view.height - view.offsetTop)}px`);
    const hidden = input.getBoundingClientRect().bottom - (view.offsetTop + view.height - bar.offsetHeight - 8);
    if (hidden > 0) window.scrollBy(0, hidden);
  };
  const moved = (): void => {
    const input = inputs.find((each) => each === document.activeElement);
    if (input && !bar.hidden) place(input);
  };
  window.visualViewport?.addEventListener('resize', moved);
  window.visualViewport?.addEventListener('scroll', moved);

  element.append(grid, complete, alert, count);
  return {
    element,
    words: () => inputs.map((input) => input.value),
    clear: () => {
      for (const [i, input] of inputs.entries()) {
        input.value = '';
        mark(i, false);
      }
      hide();
      update();
    },
    unfinished: () => {
      const wrong = inputs.findIndex((input) => input.value && !isWord(input.value));
      if (wrong >= 0) {
        inputs[wrong].focus();
        return notListed(wrong);
      }
      const empty = inputs.findIndex((input) => !input.value);
      if (empty < 0) return undefined;
      inputs[empty].focus();
      return `Word ${empty + 1} is missing. You need all ${COUNT}.`;
    },
  };
}
