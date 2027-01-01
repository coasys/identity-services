/**
 * The Holo joining service (github.com/Holo-Host/joining-service), delegated verification:
 * `POST {base}/v1/join` with our partner key, then `GET {base}/v1/join/{session}/provision`.
 * The joining service trusts our attestation of the claim `email`: its partner config allows the
 * claim `email`, `verified_at` must lie within 24 hours (and not more than 5 minutes ahead), and
 * `attested_claims` must equal `claims` (DELEGATED_VERIFICATION.md there).
 *
 * Neither the address nor the partner key is ever logged or put in an error message.
 */
import type { Env } from '../env';
import { AppError } from '../lib/errors';

/** The verification method we attest: the address vouches this identity (src/vouch/). */
export const VERIFICATION_METHOD = 'coasys_id_vouch';
/** How long one upstream call may take. */
const UPSTREAM_TIMEOUT_MS = 15_000;

export interface JoiningConfig {
  /** The base URL with `/v1`, no trailing slash. */
  baseUrl: string;
  partnerId: string;
  apiKey: string;
}

/** The answer of the route, and what the cache keeps: the keys the provision has. */
export interface JoiningProof {
  membrane_proofs: Record<string, string>;
  roles?: Record<string, { membrane_proof?: string; dna_modifiers?: Record<string, unknown> }>;
  network_config?: Record<string, unknown>;
  linker_urls?: string[];
}

/** An error of the route: the Worker's `{ error: { code, message } }`. */
export class UnytJoinError extends AppError {
  constructor(status: number, code: string, message: string) {
    super(status, code, message);
    this.name = 'UnytJoinError';
  }
}

/** The joining service's settings, or `503 joining-unconfigured` naming what is missing. */
export function joiningConfig(env: Env): JoiningConfig {
  const values = {
    JOINING_SERVICE_URL: env.JOINING_SERVICE_URL?.trim() ?? '',
    JOINING_SERVICE_PARTNER_ID: env.JOINING_SERVICE_PARTNER_ID?.trim() ?? '',
    JOINING_SERVICE_API_KEY: env.JOINING_SERVICE_API_KEY?.trim() ?? '',
  };
  const missing = Object.entries(values)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) throw new UnytJoinError(503, 'joining-unconfigured', `not configured: ${missing.join(', ')}`);
  // The partner key goes in a header: never over plain HTTP.
  if (!/^https:\/\//i.test(values.JOINING_SERVICE_URL)) {
    throw new UnytJoinError(503, 'joining-unconfigured', 'JOINING_SERVICE_URL must be an https URL');
  }
  const trimmed = values.JOINING_SERVICE_URL.replace(/\/+$/, '');
  return {
    baseUrl: trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`,
    partnerId: values.JOINING_SERVICE_PARTNER_ID,
    apiKey: values.JOINING_SERVICE_API_KEY,
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A provision body as the route answers it. Takes the legacy `{membrane_proofs}` and the current
 * `{roles: {<role>: {membrane_proof, dna_modifiers}}, network_config, linker_urls}`; a role's proof
 * also appears in `membrane_proofs` under the role's name, unless the legacy map has that name.
 */
export function parseProvision(body: unknown): JoiningProof {
  const data = isObject(body) ? body : {};
  const membrane_proofs: Record<string, string> = {};
  if (isObject(data.membrane_proofs)) {
    for (const [name, proof] of Object.entries(data.membrane_proofs)) {
      if (typeof proof === 'string') membrane_proofs[name] = proof;
    }
  }
  const result: JoiningProof = { membrane_proofs };
  if (isObject(data.roles)) {
    const roles: NonNullable<JoiningProof['roles']> = {};
    for (const [role, raw] of Object.entries(data.roles)) {
      if (!isObject(raw)) continue;
      const provision: NonNullable<JoiningProof['roles']>[string] = {};
      if (typeof raw.membrane_proof === 'string') {
        provision.membrane_proof = raw.membrane_proof;
        if (!(role in membrane_proofs)) membrane_proofs[role] = raw.membrane_proof;
      }
      if (isObject(raw.dna_modifiers)) provision.dna_modifiers = raw.dna_modifiers;
      roles[role] = provision;
    }
    result.roles = roles;
  }
  if (isObject(data.network_config)) result.network_config = data.network_config;
  if (Array.isArray(data.linker_urls) && data.linker_urls.every((url) => typeof url === 'string')) {
    result.linker_urls = data.linker_urls;
  }
  return result;
}

/** The joining service's error code: `{error: {code}}` or `{code}`, else null. */
async function upstreamCode(response: Response): Promise<string | null> {
  const body: unknown = await response.json().catch(() => null);
  if (!isObject(body)) return null;
  const code = isObject(body.error) ? body.error.code : body.code;
  return typeof code === 'string' ? code.slice(0, 64) : null;
}

const failed = (step: string, code: string, status?: number) =>
  new UnytJoinError(
    502,
    'joining-failed',
    `joining service ${step}: ${code}${status === undefined ? '' : ` (HTTP ${status})`}`,
  );

async function call(fetcher: typeof fetch, step: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetcher(url, { ...init, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch (e) {
    throw failed(step, e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network-error');
  }
}

/**
 * Joins `agentKey` with the attested `email` of the identity `did` and answers the session.
 * Throws `409 agent-already-joined` when the joining service already has the key, and
 * `502 joining-failed` (with the upstream code and status) for any other refusal.
 */
export async function joinAgent(
  config: JoiningConfig,
  fetcher: typeof fetch,
  agentKey: string,
  email: string,
  did: string,
  now: Date,
): Promise<string> {
  const join = await call(fetcher, 'join', `${config.baseUrl}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Partner-Api-Key': config.apiKey },
    body: JSON.stringify({
      agent_key: agentKey,
      claims: { email },
      delegated_verification: {
        partner_id: config.partnerId,
        verified_at: now.toISOString(),
        verification_method: VERIFICATION_METHOD,
        reference_id: did,
        attested_claims: { email },
      },
    }),
  });
  if (!join.ok) {
    const code = (await upstreamCode(join)) ?? 'join_failed';
    if (join.status === 409 && code === 'agent_already_joined') {
      throw new UnytJoinError(409, 'agent-already-joined', 'the joining service already has this agent key');
    }
    throw failed('join', code, join.status);
  }
  const joined: unknown = await join.json().catch(() => null);
  if (!isObject(joined) || joined.status !== 'ready') {
    const status = isObject(joined) && typeof joined.status === 'string' ? joined.status.slice(0, 32) : 'none';
    throw failed('join', `status-${status}`);
  }
  if (typeof joined.session !== 'string' || !joined.session) throw failed('join', 'no-session');
  return joined.session;
}

/** The provision of a joined `session`, or `502 joining-failed` (with the upstream code and status). */
export async function fetchProvision(config: JoiningConfig, fetcher: typeof fetch, session: string): Promise<JoiningProof> {
  const provision = await call(fetcher, 'provision', `${config.baseUrl}/join/${encodeURIComponent(session)}/provision`, {
    method: 'GET',
  });
  if (!provision.ok) throw failed('provision', (await upstreamCode(provision)) ?? 'provision_failed', provision.status);
  const proof = parseProvision(await provision.json().catch(() => null));
  if (Object.keys(proof.membrane_proofs).length === 0) throw failed('provision', 'empty-provision');
  return proof;
}
