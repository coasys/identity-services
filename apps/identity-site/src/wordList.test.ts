import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { closest, startingWith, wordList } from './wordList.ts';

describe('the word list', () => {
  it('is the BIP-39 English list, as the core makes phrases of it', () => {
    // The sha256 of bip-0039/english.txt, one word a line with a last line break.
    const hash = createHash('sha256').update(`${wordList().join('\n')}\n`).digest('hex');
    expect(hash).toBe('2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
  });

  it('names one word by its first four letters', () => {
    expect(new Set(wordList().map((word) => word.slice(0, 4))).size).toBe(2048);
  });

  it('suggests as the core does: the same first four letters, else the nearest word', () => {
    expect(closest('abandonned')).toBe('abandon');
    expect(closest('zoro')).toBe('zero');
    expect(closest('qqqqqqqq')).toBeUndefined();
    expect(startingWith('')).toEqual([]);
  });
});
