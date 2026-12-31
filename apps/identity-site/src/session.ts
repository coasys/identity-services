import { Ad4mClient, type CapabilityInput, RpcError, type SessionChallenge, type SignedKeyStatement } from '@coasys/ad4m';

import type { RegisteredApp } from './registry';

/** Who may join a host (`host.info`, `signup`): anyone, only with an operator's invite link, or no one. */
export type SignupPolicy = 'anyone' | 'by_invite' | 'no_one';

/** What a person reads when a host will not take them, by the reason. */
export const JOIN_REFUSED = {
  closed: 'This host isn’t taking new people.',
  needsInvite: 'This host needs an invite link from its operator.',
  badInvite: 'This invite link was used, revoked or has expired. Ask for a new one.',
  full: 'This host is full.',
  // `already-a-tenant` from a host not in the person's list: a join still pending, or a removal the host has not seen yet.
  earlierEntry: 'This host still has an earlier entry for you. Try again in a few minutes.',
} as const;

/**
 * The refusal code of a failed `host.join`, or `undefined`. The client rejects with an `RpcError`, whose `body` is the
 * executor's text `<code>: <reason>` (its `message` adds `RPC error <status>: ` in front).
 */
export function refusalCode(failure: unknown): string | undefined {
  if (!(failure instanceof RpcError) || !failure.body.includes(':')) return undefined;
  return failure.body.split(':')[0].trim();
}

/** The parts of `host.info` this site reads. `name` is the host's own word. */
export interface HostInfo {
  multiUser: boolean;
  signup: SignupPolicy;
  name: string;
  full: boolean;
  runByCoasys: boolean;
}

/** Why the host would refuse a join with this invite secret (none for a host that takes anyone), in words; `undefined` when it would not. */
export function refusalOf(info: HostInfo, inviteSecret: string | undefined): string | undefined {
  if (!info.multiUser || info.signup === 'no_one') return JOIN_REFUSED.closed;
  if (info.signup === 'by_invite' && !inviteSecret) return JOIN_REFUSED.needsInvite;
  if (info.full) return JOIN_REFUSED.full;
  return undefined;
}

/**
 * The executor calls a web sign-in makes, with no token: the person proves themself with a signed
 * statement. The key that signs it is the master key, or in a linked browser that browser's own device key.
 */
export interface Executor {
  /** What anyone may know of the host (`host.info`). */
  hostInfo(): Promise<HostInfo>;
  /**
   * Starts the host's join of this identity from a node offer (`host.join`): the host makes its own device key and claims the offer.
   * `inviteSecret` is the secret of the operator's invite link, for a host that takes people by invite.
   * `deviceDid` is the `did:key` of the device key the host made and claimed the offer with.
   */
  hostJoin(did: string, offerString: string, inviteSecret?: string): Promise<{ joinHandle: string; deviceDid: string }>;
  /** `pending`, `active`, `expired` or `failed` (`host.joinStatus`). */
  hostJoinStatus(joinHandle: string): Promise<{ state: string; reason: string | null }>;
  sessionChallenge(): Promise<SessionChallenge>;
  /** `app` is this site's entry: the host shows its name, never one that the app chose. */
  loginWithKeyForWeb(proof: SignedKeyStatement, app: RegisteredApp): Promise<{ code: string }>;
  close(): void;
}

export type ExecutorFactory = (address: string) => Executor;

/** An executor reached through the ad4m client. */
export const ad4mExecutor: ExecutorFactory = (address) => {
  const client = new Ad4mClient(address);
  return {
    hostInfo: () => client.host.info(),
    hostJoin: (did, offerString, inviteSecret) => client.host.join(did, offerString, inviteSecret),
    hostJoinStatus: (joinHandle) => client.host.joinStatus(joinHandle),
    sessionChallenge: () => client.agent.sessionChallenge(),
    loginWithKeyForWeb: (proof, { name, origin }) =>
      client.agent.loginWithKeyForWeb(proof, { appName: name, appDesc: '', appDomain: new URL(origin).host }),
    close: () => client.close(),
  };
};

/** The statement's audience: the origin the executor is dialed at, as http(s), never ws(s). */
const audienceOf = (address: string): string => new URL(address.replace(/^ws/, 'http')).origin;

/** Who signs a statement: the identity's scid and the multikey of the key that will sign (the master key, or a linked browser's). */
export interface StatementSigner {
  scid: string;
  key: string;
}

/** An unsigned statement, as `statementBytes` takes it. */
export type Statement = SignedKeyStatement['statement'];
/** A statement with its signature, as the executor takes it. */
export type SignedStatement = SignedKeyStatement;

const base = (who: StatementSigner, address: string, c: SessionChallenge, nowSeconds: number) => ({
  v: 1,
  scid: `did:scid:coasys:1:${who.scid}`,
  key: who.key,
  executor: c.executor,
  audience: audienceOf(address),
  challenge: c.challenge,
  issuedAt: nowSeconds,
});

/** What a web login asks for, signed with it: the executor grants exactly this. */
export interface StatementApp {
  appId: string;
  capabilities: CapabilityInput[];
}

/**
 * The `login` statement of a web client, unsigned: it names the app's origin, the app, its
 * capabilities and the PKCE challenge. Its `client` is always `web`, never `native`: the executor
 * takes a `native` statement as one of a native app on the operator's identity.
 */
export const loginStatement = (
  who: StatementSigner,
  address: string,
  c: SessionChallenge,
  origin: string,
  codeChallenge: string,
  app: StatementApp,
  nowSeconds: number,
): Statement => ({
  ...base(who, address, c, nowSeconds),
  purpose: 'login',
  client: { kind: 'web', origin },
  codeChallenge,
  app,
});

/** The `renew` statement, unsigned, for the grant the app's session holds. */
export const renewStatement = (
  who: StatementSigner,
  address: string,
  c: SessionChallenge,
  origin: string,
  grant: string,
  nowSeconds: number,
): Statement => ({
  ...base(who, address, c, nowSeconds),
  purpose: 'renew',
  client: { kind: 'web', origin },
  grant,
});
