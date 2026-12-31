import { describe, expect, it } from 'vitest';
import { canonicalEmail } from './canonical-email';

describe('canonicalEmail', () => {
  it.each([
    // Gmail: dots, tags, googlemail.com
    ['J.o.h.n.Smith+news@Gmail.com', 'johnsmith@gmail.com'],
    ['john.smith@googlemail.com', 'johnsmith@gmail.com'],
    ['johnsmith+a+b@gmail.com', 'johnsmith@gmail.com'],
    // Tags only: dots are part of the name
    ['jo.hn+x@outlook.com', 'jo.hn@outlook.com'],
    ['john+x@icloud.com', 'john@icloud.com'],
    ['john+x@proton.me', 'john@proton.me'],
    // Proton: `.`, `_` and `-` are transparent, and no other account can own a variant
    ['j.o_h-n+x@proton.me', 'john@proton.me'],
    ['J_ohn@protonmail.com', 'john@protonmail.com'],
    ['jo-hn@pm.me', 'john@pm.me'],
    ['jo.hn+x@protonmail.ch', 'john@protonmail.ch'],
    ['john+x@fastmail.com', 'john@fastmail.com'],
  ])('%s is %s', (typed, canonical) => {
    expect(canonicalEmail(typed)).toBe(canonical);
  });

  it.each([
    'john.smith@example.org',
    'john+news@example.org', // may be a mailbox of its own
    'john.smith@company.com', // Google Workspace: dots count
    'john+x@mail.gmail.com', // not gmail.com
    'john+x@notgmail.com',
    'john-x@gmail.com',
    '+tag@gmail.com', // names no mailbox
    '.+tag@gmail.com',
    '_+tag@proton.me', // names no mailbox
    'john@pm.me.example.org',
  ])('leaves %s alone', (typed) => {
    expect(canonicalEmail(typed)).toBe(typed);
  });

  it('trims and lowercases every address', () => {
    expect(canonicalEmail('  Person@Example.org ')).toBe('person@example.org');
  });

  it('does not merge different mailboxes', () => {
    const different = ['a.b@outlook.com', 'ab@outlook.com', 'ab@hotmail.com', 'ab@gmail.com', 'ab@example.org'];
    expect(new Set(different.map(canonicalEmail)).size).toBe(different.length);
  });

  it('is stable: the canonical form is its own canonical form', () => {
    for (const a of ['J.o+x@googlemail.com', 'a+b@live.com', 'A.b+c@example.org']) {
      expect(canonicalEmail(canonicalEmail(a))).toBe(canonicalEmail(a));
    }
  });
});
