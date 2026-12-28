import { beforeEach, describe, expect, it } from 'vitest';

import { approvedHosts, covers } from './usedHosts.ts';

const ORIGIN = 'https://notes.example';
const HOST = 'https://host.example';
const READ = { with: { domain: '*', pointers: ['*'] }, can: ['READ'] };
const some = { with: { domain: 'perspective', pointers: ['p1', 'p2'] }, can: ['READ', 'UPDATE'] };

beforeEach(() => window.localStorage.clear());

describe('covers', () => {
  it('holds when every capability asked is one that was kept, whatever the order', () => {
    expect(covers([READ, some], [READ])).toBe(true);
    expect(covers([some], [{ with: { domain: 'perspective', pointers: ['p2', 'p1'] }, can: ['UPDATE', 'READ'] }])).toBe(
      true,
    );
  });

  it('fails when a domain, a pointer or an action differs, or the app asks for more', () => {
    expect(covers([READ], [{ ...READ, can: ['READ', 'UPDATE'] }])).toBe(false);
    expect(covers([READ], [{ ...READ, can: ['*'] }])).toBe(false);
    expect(covers([READ], [{ with: { domain: 'x', pointers: ['*'] }, can: ['READ'] }])).toBe(false);
    expect(covers([some], [{ ...some, with: { ...some.with, pointers: ['p1'] } }])).toBe(false);
    expect(covers([READ], [READ, some])).toBe(false);
  });

  it('fails for what is not a capability list', () => {
    expect(covers(undefined as never, [READ])).toBe(false);
    expect(covers([{} as never], [READ])).toBe(false);
  });
});

describe('approvedHosts', () => {
  it('keeps the capabilities of the last consent for an origin and host', () => {
    const store = approvedHosts(window.localStorage);
    store.add(ORIGIN, HOST, [READ, some]);
    expect(store.has(ORIGIN, HOST)).toBe(true);
    expect(store.allows(ORIGIN, HOST, [some])).toBe(true);
    store.add(ORIGIN, HOST, [READ]);
    expect(store.allows(ORIGIN, HOST, [some])).toBe(false);
    expect(store.allows(ORIGIN, HOST, [READ])).toBe(true);
  });

  it('allows nothing for another host or another origin', () => {
    const store = approvedHosts(window.localStorage);
    store.add(ORIGIN, HOST, [READ]);
    expect(store.allows(ORIGIN, 'https://other.example', [READ])).toBe(false);
    expect(store.allows('https://other.example', HOST, [READ])).toBe(false);
    expect(store.has('https://other.example', HOST)).toBe(false);
  });

  it('counts a bare host of the old format for has, never for allows', () => {
    window.localStorage.setItem('coasys-approved-hosts', JSON.stringify({ [ORIGIN]: [HOST] }));
    const store = approvedHosts(window.localStorage);
    expect(store.has(ORIGIN, HOST)).toBe(true);
    expect(store.allows(ORIGIN, HOST, [READ])).toBe(false);
    store.add(ORIGIN, HOST, [READ]);
    expect(store.allows(ORIGIN, HOST, [READ])).toBe(true);
  });

  it('reads damaged storage as nothing approved', () => {
    window.localStorage.setItem('coasys-approved-hosts', '{"https://notes.example":[null,{"host":1}]}');
    const store = approvedHosts(window.localStorage);
    expect(store.has(ORIGIN, HOST)).toBe(false);
    expect(store.allows(ORIGIN, HOST, [READ])).toBe(false);
  });
});
