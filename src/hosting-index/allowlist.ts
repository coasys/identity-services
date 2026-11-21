/**
 * The operators allowed to list hosts (AR-07 4.3.1, 4.4).
 *
 * Changed only by a reviewed commit: CODEOWNERS requires a code-owner review
 * for this file, and `allowlist.test.ts` fails CI on a malformed list (AR-07-R2,
 * R3). The list holds no names of people, no email addresses and no host
 * addresses.
 *
 * Add an entry with a pull request on coasys/identity-services; remove one the same way.
 * Coasys cloud's operator identity gets the one entry with `runByCoasys: true`.
 */
export interface AllowListEntry {
  /** The operator's identity: did:scid:coasys:1:<scid>. */
  scid: string;
  /** A label for reviewers; the listing shows the name the operator publishes, not this. */
  label: string;
  /** True only for Coasys's own operator identity (Coasys cloud). */
  runByCoasys: boolean;
  /** When present, only these executor device keys (did:key) may publish. */
  executors?: string[];
  /** How many listings this identity may have that are not withdrawn (1-5). */
  maxListings: number;
  /** The pull request that added or last changed the entry, e.g. "identity-services#12". */
  approvalRef: string;
  /** ISO date (YYYY-MM-DD) of that change. */
  approvedOn: string;
}

// No operator is approved yet. Coasys cloud's entry is added by the pull request
// that carries its did:scid and device key.
export const OPERATOR_ALLOW_LIST: readonly AllowListEntry[] = [];
