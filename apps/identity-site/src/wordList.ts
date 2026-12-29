import { masterWords } from '@coasys/identity-wasm';

/** The words of the BIP-39 English list: 11 bits each. */
const SIZE = 2048;

let list: readonly string[] | undefined;

/**
 * The list the recovery phrase is made of, in its order, asked from the core, which holds it: the first word of a phrase
 * is the first 11 bits of its entropy. The wasm has no export for the list itself. Call `ready()` first.
 */
export function wordList(): readonly string[] {
  list ??= Array.from({ length: SIZE }, (_, i) => {
    const entropy = new Uint8Array(16);
    entropy[0] = i >> 3;
    entropy[1] = (i & 7) << 5;
    return masterWords(entropy)[0];
  });
  return list;
}

/** At most `count` words that start with `text`, in the list's order, so a whole word comes first. */
export const startingWith = (text: string, count = 4): string[] =>
  text ? wordList().filter((word) => word.startsWith(text)).slice(0, count) : [];

/**
 * A list word for one the list lacks, as the core picks it (`words.rs` `suggest`): the word with the same first four
 * letters, else the nearest at an edit distance of 1 or 2. The wasm gives the core's pick only inside a message.
 */
export function closest(word: string): string | undefined {
  const same = word.length >= 4 ? startingWith(word.slice(0, 4), 1)[0] : undefined;
  if (same) return same;
  let best: string | undefined;
  let near = 3;
  for (const candidate of wordList()) {
    const d = distance(word, candidate);
    if (d < near) [near, best] = [d, candidate];
  }
  return best;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    let before = row[0];
    row[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const above = row[j + 1];
      row[j + 1] = a[i] === b[j] ? before : 1 + Math.min(before, row[j], above);
      before = above;
    }
  }
  return row[b.length];
}
