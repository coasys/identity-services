import type { CapabilityInput } from '@coasys/ad4m';

const KEY = 'coasys-used-hosts';
const MOST = 20;

/** When this browser last signed in to each host, by address (unix ms). Addresses, not secrets. */
export function usedHosts(storage: Storage | undefined): Record<string, number> {
  try {
    const kept: unknown = JSON.parse(storage?.getItem(KEY) ?? '{}');
    return kept && typeof kept === 'object' ? (kept as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** The addresses of `used`, the last used first. */
const newestFirst = (used: Record<string, number>): string[] => Object.keys(used).sort((a, b) => used[b] - used[a]);

/** The host this browser signed in to last. */
export const lastHost = (storage: Storage | undefined): string | undefined => newestFirst(usedHosts(storage))[0];

export function rememberHost(storage: Storage | undefined, address: string, now = Date.now()): void {
  const used = { ...usedHosts(storage), [address]: now };
  try {
    const kept = newestFirst(used).slice(0, MOST);
    storage?.setItem(KEY, JSON.stringify(Object.fromEntries(kept.map((url) => [url, used[url]]))));
  } catch {
    // The list is then only in another order next time.
  }
}

const APPROVED = 'coasys-approved-hosts';

/** A bare host is the old format. */
type Approval = string | { host: string; capabilities: CapabilityInput[] };

/** A capability by what it says: its domain and the sets of its pointers and actions, whatever their order. */
const capabilityKey = (c: CapabilityInput): string =>
  JSON.stringify([c.with.domain, [...new Set(c.with.pointers)].sort(), [...new Set(c.can)].sort()]);

/** Whether every capability asked is one of those kept, compared exactly (cleaned capabilities, see `cleanCapabilities`). */
export function covers(kept: CapabilityInput[], asked: CapabilityInput[]): boolean {
  try {
    const have = new Set(kept.map(capabilityKey));
    return asked.every((c) => have.has(capabilityKey(c)));
  } catch {
    return false;
  }
}

/**
 * The hosts the person signed in to for an app in this browser, by the app's origin, with the capabilities they signed
 * for there. A renewal needs only the host (`has`); the picker is skipped only for capabilities the last consent held
 * (`allows`). An entry of the old format, a bare host, counts for `has` and never for `allows`.
 */
export function approvedHosts(storage: Storage | undefined) {
  const read = (): Record<string, Approval[]> => {
    try {
      const kept: unknown = JSON.parse(storage?.getItem(APPROVED) ?? '{}');
      return kept && typeof kept === 'object' ? (kept as Record<string, Approval[]>) : {};
    } catch {
      return {};
    }
  };
  const of = (all: Record<string, Approval[]>, origin: string): Approval[] => {
    const entries = Object.hasOwn(all, origin) ? all[origin] : [];
    return Array.isArray(entries) ? entries : [];
  };
  const hostOf = (entry: Approval): unknown => (typeof entry === 'string' ? entry : entry?.host);
  return {
    has: (origin: string, host: string): boolean => of(read(), origin).some((entry) => hostOf(entry) === host),
    allows: (origin: string, host: string, asked: CapabilityInput[]): boolean =>
      of(read(), origin).some(
        (entry) => typeof entry === 'object' && entry?.host === host && covers(entry.capabilities, asked),
      ),
    /** The last consent counts: the capabilities replace what was kept for this origin and host. */
    add: (origin: string, host: string, capabilities: CapabilityInput[]): void => {
      const all = read();
      const entries = [{ host, capabilities }, ...of(all, origin).filter((entry) => hostOf(entry) !== host)].slice(
        0,
        MOST,
      );
      try {
        storage?.setItem(APPROVED, JSON.stringify({ ...all, [origin]: entries }));
      } catch {
        // The app then asks the person to sign in again.
      }
    },
  };
}

export function forgetHosts(storage: Storage | undefined): void {
  storage?.removeItem(KEY);
  storage?.removeItem(APPROVED);
}
