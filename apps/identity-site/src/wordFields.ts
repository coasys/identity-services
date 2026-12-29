import { button, node, status } from './look/parts';
import { closest, startingWith, wordList } from './wordList';

/**
 * The twelve numbered fields of a recovery phrase, with words of the list to tap while one is typed. The words are in
 * these inputs and nowhere else: nothing here stores, logs or sends them, and `clear` empties them.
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
/** So many letters name one word of the list. */
const ENOUGH = 4;
/** After a word was taken at those letters, typing that stops this long has ended it. */
const PAUSE_MS = 800;

const lettersIn = (text: string): string[] => text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
const isWord = (text: string): boolean => wordList().includes(text);
/** A pasted word, or the one word that its first four letters name. */
const whole = (text: string): string => {
  if (text.length < ENOUGH || isWord(text)) return text;
  const found = startingWith(text, 2);
  return found.length === 1 ? found[0] : text;
};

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
  const complete = node('p', `All ${COUNT} words are in.`, 'unseen');
  complete.tabIndex = -1;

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
  /**
   * Set when a word was taken at four letters: its writer may still be typing it, typos and all, into the field the
   * focus went to. What arrives there belongs to that word and is dropped, until a space, the key for next, a tap on a
   * field or a pause.
   */
  let tail: { at: number; until: number } | undefined;
  const trailing = (at: number): boolean => tail?.at === at && Date.now() < tail.until;

  const update = (): void => {
    const known = inputs.filter((input) => isWord(input.value)).length;
    count.textContent = `${known} of ${COUNT} words`;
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
    if (!text || (!found.length && !wrong)) return hide();
    hint.textContent = wrong ? (near ? 'Not in the list. Did you mean' : 'Not in the list') : '';
    hint.hidden = !wrong;
    offered.replaceChildren(...found.map((word) => button(word, () => take(at, word))));
    bar.setAttribute('aria-label', `Suggestions for word ${at + 1}`);
    inputs[at].parentElement!.after(bar);
    bar.hidden = false;
    place(inputs[at]);
  };

  /** Puts `word` in field `at` and goes to the next empty one. `early`: the word may still be being typed. */
  const take = (at: number, word: string, early = false): void => {
    inputs[at].value = word;
    mark(at, false);
    hide();
    update();
    onChange();
    const order = inputs.map((_, i) => (at + 1 + i) % COUNT);
    const next = order.find((i) => !inputs[i].value);
    tail = next !== undefined && early ? { at: next, until: Date.now() + PAUSE_MS } : undefined;
    if (next === undefined) complete.focus();
    else inputs[next].focus();
  };

  /** Several words at once: a paste into any field. Twelve start at the first. */
  const spread = (at: number, tokens: string[]): void => {
    tail = undefined;
    if (tokens.length > COUNT) {
      inputs[at].value = '';
      update();
      alert.textContent = `That is ${tokens.length} words. Paste exactly ${COUNT}.`;
      return;
    }
    const first = Math.min(at, COUNT - tokens.length);
    tokens.forEach((token, i) => (inputs[first + i].value = whole(token)));
    tokens.forEach((_, i) => mark(first + i, !isWord(inputs[first + i].value)));
    hide();
    update();
    onChange();
    // ui-copy-ignore
    const wrong = inputs.find((input) => input.hasAttribute('aria-invalid'));
    const empty = inputs.find((input) => !input.value);
    (wrong ?? empty ?? complete).focus();
  };

  const typed = (at: number, event: Event): void => {
    const input = inputs[at];
    const raw = input.value;
    // Letters of the word just taken. A paste or a deletion is something else.
    if (trailing(at) && !/^(delete|insertFrom)/.test((event as InputEvent).inputType ?? '')) {
      input.value = '';
      tail = /\s/.test(raw) ? undefined : { at, until: Date.now() + PAUSE_MS };
      return;
    }
    tail = undefined;
    const tokens = lettersIn(raw);
    if (tokens.length > 1) return spread(at, tokens);
    const text = tokens[0] ?? '';
    const ended = /\s/.test(raw);
    if (text !== raw) input.value = text;
    onChange();
    update();
    if (ended) {
      const [first] = startingWith(text, 1);
      return first ? take(at, first) : offer(at);
    }
    // Somebody who deletes is mending: the field must not fill itself again under their thumb.
    const deleting = (event as InputEvent).inputType?.startsWith('delete');
    const found = startingWith(text, 2);
    if (!deleting && text.length >= ENOUGH && found.length === 1) return take(at, found[0], true);
    offer(at);
  };

  /** What a field holds once the person is elsewhere. */
  const leave = (at: number): void => {
    const input = inputs[at];
    const text = input.value;
    if (text) {
      input.value = whole(text);
      mark(at, !isWord(input.value));
    }
    update();
  };

  const enter = (at: number): void => {
    const input = inputs[at];
    const [first] = startingWith(input.value, 1);
    if (first && first !== input.value) take(at, first);
    else if (input.value && !first) offer(at);
    else if (inputs.every((each) => isWord(each.value))) onSend();
    else if (input.value) take(at, input.value);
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
    input.addEventListener('input', (event) => typed(i, event));
    input.addEventListener('paste', (event) => {
      const tokens = lettersIn(event.clipboardData?.getData('text') ?? '');
      if (tokens.length < 2) return;
      event.preventDefault();
      spread(i, tokens);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      // The key that ends a word taken early does nothing more.
      const ending = trailing(i);
      tail = undefined;
      if (ending) return;
      if (event.key === 'Enter') return enter(i);
      const [first] = startingWith(input.value, 1);
      if (first) take(i, first);
    });
    // Somebody who taps a field means what they type next.
    input.addEventListener('pointerdown', () => (tail = undefined));
    input.addEventListener('focus', () => {
      if (tail && tail.at !== i) tail = undefined;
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
      tail = undefined;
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
