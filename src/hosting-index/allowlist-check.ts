import type { AllowListEntry } from './allowlist';
import { didKeyToMultikey } from './encoding';

const SCID_RE = /^did:scid:coasys:1:[A-Za-z0-9_-]{8,}$/;
const APPROVAL_REF_RE = /^[\w.-]+\/?[\w.-]*#\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The CI checks of AR-07 4.4 step 3 / AR-07-R3. Returns one message per
 * problem; an empty array means the list is well formed. (The second CI step,
 * "a new scid has a key log in the shared store", needs the store and is not
 * part of this pure check.)
 */
export function validateAllowList(entries: readonly AllowListEntry[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  let coasysEntries = 0;

  entries.forEach((entry, i) => {
    const at = `entry ${i} (${entry.label ?? '?'})`;
    if (!SCID_RE.test(entry.scid)) problems.push(`${at}: malformed scid`);
    if (seen.has(entry.scid)) problems.push(`${at}: duplicate scid`);
    seen.add(entry.scid);
    if (entry.runByCoasys) coasysEntries++;
    if (!Number.isInteger(entry.maxListings) || entry.maxListings < 1 || entry.maxListings > 5) {
      problems.push(`${at}: maxListings must be an integer from 1 to 5`);
    }
    for (const executor of entry.executors ?? []) {
      if (!didKeyToMultikey(executor)) problems.push(`${at}: malformed pinned executor ${executor}`);
    }
    if (entry.executors && entry.executors.length === 0) {
      problems.push(`${at}: executors must be absent or non-empty`);
    }
    if (!entry.label) problems.push(`${at}: label missing`);
    if (!entry.approvalRef || !APPROVAL_REF_RE.test(entry.approvalRef)) {
      problems.push(`${at}: approvalRef missing or malformed`);
    }
    if (!entry.approvedOn || !DATE_RE.test(entry.approvedOn)) {
      problems.push(`${at}: approvedOn missing or not YYYY-MM-DD`);
    }
  });

  if (coasysEntries > 1) problems.push('more than one runByCoasys entry');
  return problems;
}

/** The entry for an operator identity, or undefined. */
export function findEntry(
  list: readonly AllowListEntry[],
  scid: string,
): AllowListEntry | undefined {
  return list.find((e) => e.scid === scid);
}

/** True when `deviceDid` (a did:key) may publish under `entry`. */
export function deviceAdmitted(entry: AllowListEntry, deviceDid: string): boolean {
  return !entry.executors || entry.executors.includes(deviceDid);
}

/** The entry that admits `deviceDid` for operator `scid`, or undefined when the operator or the device is not allowed. */
export function admittedEntry(
  list: readonly AllowListEntry[],
  scid: string,
  deviceDid: string,
): AllowListEntry | undefined {
  const entry = findEntry(list, scid);
  return entry && deviceAdmitted(entry, deviceDid) ? entry : undefined;
}
