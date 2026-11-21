/** Hosting index types (AR-07 4.3.2). No Unyt or membrane-proof types: out of scope for this slice. */

export type ListingState = 'listed' | 'unreachable' | 'delisted' | 'withdrawn';

export type DelistReason =
  | 'unreachable-7-days'
  | 'executor-mismatch'
  | 'operator-mismatch'
  | 'key-refused'
  | 'charging'
  | 'not-allowed';

export interface PricingItem {
  description: string;
  priceInHOT: number;
  unit: 'credits';
}

export interface ListedModel {
  name: string;
  kind: 'llm' | 'embedding' | 'transcription';
}

/** What the operator publishes (devices__offer). */
export interface ListingDraft {
  name: string;
  description: string;
  location: string;
  url: string;
  aiModels: ListedModel[];
  rates: PricingItem[];
}

/** What host.info told the index at the last good check (a subset of AR-05's HostInfo). */
export interface HostFacts {
  executorDid: string | null;
  operatorDid: string | null;
  signup: 'anyone' | 'by_invite' | 'no_one';
  admitsGuests: boolean;
  freeAccess: boolean;
  full: boolean;
  version: string;
}

/** One entry of GET /v1/index/hosts. */
export interface HostListing {
  listingId: string;
  name: string;
  description: string;
  location: string;
  url: string;
  executorDid: string;
  operatorDid: string;
  runByCoasys: boolean;
  aiModels: ListedModel[];
  rates: PricingItem[];
  signup: HostFacts['signup'];
  admitsGuests: boolean;
  freeAccess: boolean;
  full: boolean;
  approval: { kind: 'allow-list'; since: string };
  lastSeenAt: string;
  version: string;
}

/** The operator's own view of a listing: HostListing plus its state. */
export type OwnListing = HostListing & { state: ListingState; reason?: string };

/** An open operator session, as the routes see it. */
export interface IndexSession {
  scid: string;
  /** The device key as did:key. */
  deviceKey: string;
}
