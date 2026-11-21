import { describe, expect, it } from 'vitest';
import { OPERATOR_ALLOW_LIST, type AllowListEntry } from './allowlist';
import { STAGING_ALLOW_LIST } from './allowlist.staging';
import { validateAllowList } from './allowlist-check';

const good: AllowListEntry = {
  scid: 'did:scid:coasys:1:abcdefgh12345678',
  label: 'Coasys cloud',
  runByCoasys: true,
  executors: ['did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK'],
  maxListings: 1,
  approvalRef: 'identity-services#412',
  approvedOn: '2026-11-01',
};

describe('the real allow lists (this is the CI check, AR-07-R3)', () => {
  it('production list is well formed', () => {
    expect(validateAllowList(OPERATOR_ALLOW_LIST)).toEqual([]);
  });
  it('staging list is well formed', () => {
    expect(validateAllowList(STAGING_ALLOW_LIST)).toEqual([]);
  });
});

describe('validateAllowList', () => {
  it('accepts a good entry', () => {
    expect(validateAllowList([good])).toEqual([]);
  });

  it('rejects a malformed scid', () => {
    expect(validateAllowList([{ ...good, scid: 'did:web:example.org' }])).toContainEqual(expect.stringContaining('malformed scid'));
  });

  it('rejects a duplicate scid', () => {
    expect(validateAllowList([good, { ...good, runByCoasys: false }])).toContainEqual(expect.stringContaining('duplicate scid'));
  });

  it('rejects two runByCoasys entries', () => {
    const second = { ...good, scid: 'did:scid:coasys:1:zyxwvuts87654321' };
    expect(validateAllowList([good, second])).toContainEqual(expect.stringContaining('more than one runByCoasys'));
  });

  it('rejects a malformed pinned executor', () => {
    expect(validateAllowList([{ ...good, executors: ['did:key:nope'] }])).toContainEqual(expect.stringContaining('pinned executor'));
    expect(validateAllowList([{ ...good, executors: [] }])).toContainEqual(expect.stringContaining('executors must be'));
  });

  it('rejects maxListings 0 and 6', () => {
    for (const maxListings of [0, 6, 1.5]) {
      expect(validateAllowList([{ ...good, maxListings }])).toContainEqual(expect.stringContaining('maxListings'));
    }
  });

  it('rejects a missing approvalRef or approvedOn', () => {
    expect(validateAllowList([{ ...good, approvalRef: '' }])).toContainEqual(expect.stringContaining('approvalRef'));
    expect(validateAllowList([{ ...good, approvedOn: 'last week' }])).toContainEqual(expect.stringContaining('approvedOn'));
  });
});
