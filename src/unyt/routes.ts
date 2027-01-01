import { createRoute, z } from '@hono/zod-openapi';
import { and, eq, isNull } from 'drizzle-orm';
import { bodyLimit } from 'hono/body-limit';
import { getDb } from '../db';
import { unytAgents, vouches } from '../db/schema';
import { MEMBRANE_HEADER, requireMembrane } from '../middleware/membrane';
import { rateLimit } from '../middleware/rate-limit';
import { createOpenAPIApp, ErrorResponseSchema } from '../openapi';
import { emailHmac, envNumber } from '../vouch/service';
import { fetchProvision, joinAgent, joiningConfig, UnytJoinError, type JoiningProof } from './joining';
import { joiningMode, provisionSelf, selfConfig } from './self';

/** Agent keys (reserved, joined or provisioned) per identity, unless MAX_AGENTS_PER_IDENTITY says otherwise. */
export const DEFAULT_MAX_AGENTS_PER_IDENTITY = 3;

/** 20 join requests an hour per identity (cached answers included). An executor asks once per
 * agent key; the cap of agent keys bounds the upstream joins, this bounds the retries. */
const joinRateLimit = rateLimit({
  max: 20,
  windowSeconds: 3600,
  keyFn: (c) => `unyt-join:${c.get('membranePass').did}`,
});

/** The largest body the membrane reads (it hashes the whole body before any other check). */
export const MAX_JOIN_BODY_BYTES = 16 * 1024;

const joinBodyLimit = bodyLimit({
  maxSize: MAX_JOIN_BODY_BYTES,
  onError: () => {
    throw new UnytJoinError(413, 'body-too-large', `the body may have at most ${MAX_JOIN_BODY_BYTES} bytes`);
  },
});

const JoinBodySchema = z
  .object({
    agentKey: z
      .string()
      .regex(/^uhCAk[A-Za-z0-9_-]{48}$/, 'must be a Holochain agent key (uhCAk…)')
      .openapi({ example: 'uhCAkSvfYX0yKLWy0nyQJ1nJ7jT5LzXqC3gDPxn6wVJhCPFGoNVsU' }),
    email: z.string().trim().max(254).email().openapi({ example: 'person@example.org' }),
  })
  .openapi('UnytJoinBody');

const JoinProofSchema = z
  .object({
    membrane_proofs: z.record(z.string(), z.string()).openapi({ description: 'Proof by role name (legacy shape)' }),
    roles: z
      .record(
        z.string(),
        z.object({
          membrane_proof: z.string().optional(),
          dna_modifiers: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .optional(),
    network_config: z.record(z.string(), z.unknown()).optional(),
    linker_urls: z.array(z.string()).optional(),
  })
  .openapi('UnytJoinProof');

const error = (description: string) => ({
  description,
  content: { 'application/json': { schema: ErrorResponseSchema } },
});

const joinRoute = createRoute({
  method: 'post',
  path: '/join',
  tags: ['Unyt'],
  summary: 'Get the Unyt joining proof for an agent key',
  description:
    `Behind the Coasys membrane (header \`${MEMBRANE_HEADER}\`). The address must vouch the pass's identity. ` +
    'The joining service is asked once per agent key; the same identity asking again for the same key gets the kept answer.',
  request: {
    headers: z.object({ [MEMBRANE_HEADER.toLowerCase()]: z.string().optional().openapi({ description: 'The membrane header' }) }),
    body: { content: { 'application/json': { schema: JoinBodySchema } }, required: true },
  },
  responses: {
    200: { description: 'The provision', content: { 'application/json': { schema: JoinProofSchema } } },
    400: error('The body is not `{agentKey, email}`'),
    401: error('`membrane-required` (no header) or `membrane-invalid` (the message names the failed check)'),
    403: error('`email-not-vouched`: the address does not vouch the identity of the pass'),
    409: error('`agent-limit`: the identity has its maximum of agent keys; `agent-already-joined`: the key is taken'),
    413: error(`\`body-too-large\`: the body has more than ${MAX_JOIN_BODY_BYTES} bytes`),
    429: error('`RATE_LIMITED`: 20 requests an hour per identity'),
    502: error('`joining-failed`: the joining service refused (its code and status are in the message)'),
    503: error(
      '`joining-unconfigured`: a setting of the joining service (or VOUCH_SECRET) is missing; ' +
        '`joining-mode-refused`: JOINING_MODE=self outside dev and staging',
    ),
  },
});

/**
 * The Unyt joining route, mounted at `/api/unyt`. `fetcher` calls the joining service (tests pass
 * their own); `now` is the membrane's clock, in unix seconds.
 */
export function createUnytRoutes(
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  now: () => number = () => Math.floor(Date.now() / 1000),
) {
  const routes = createOpenAPIApp();
  routes.use('/join', joinBodyLimit);
  routes.use('/join', requireMembrane(now));
  routes.use('/join', joinRateLimit);

  routes.openapi(joinRoute, async (c) => {
    const { agentKey, email } = c.req.valid('json');
    const { did } = c.get('membranePass');
    const secret = c.env.VOUCH_SECRET;
    if (!secret || secret.length < 32) {
      throw new UnytJoinError(503, 'joining-unconfigured', 'not configured: VOUCH_SECRET');
    }
    // Before any row is read: production never answers from a signer of its own.
    const signer = joiningMode(c.env) === 'self' ? await selfConfig(c.env) : null;

    const db = getDb(c.env.DB);
    const [vouch] = await db
      .select({ did: vouches.did })
      .from(vouches)
      .where(and(eq(vouches.emailHmac, await emailHmac(secret, email)), eq(vouches.did, did)));
    if (!vouch) throw new UnytJoinError(403, 'email-not-vouched', 'the address does not vouch this identity');

    /** The row of the agent key, or `409 agent-already-joined` when another identity holds it. */
    const held = async () => {
      const [row] = await db.select().from(unytAgents).where(eq(unytAgents.agentKey, agentKey));
      if (row && row.did !== did) {
        throw new UnytJoinError(409, 'agent-already-joined', 'this agent key belongs to another identity');
      }
      return row;
    };
    const kept = (provision: string) => c.json(JSON.parse(provision) as JoiningProof, 200);
    const mine = and(eq(unytAgents.agentKey, agentKey), eq(unytAgents.did, did));

    let row = await held();
    // A kept provision is the joining service's. The signer of this Worker signs again at each request (below).
    if (row?.provision && !signer) return kept(row.provision);
    const config = signer ? null : joiningConfig(c.env);
    let created = false;
    if (!row) {
      const max = envNumber(c.env.MAX_AGENTS_PER_IDENTITY, DEFAULT_MAX_AGENTS_PER_IDENTITY);
      if (!Number.isSafeInteger(max) || max < 0) {
        throw new UnytJoinError(503, 'joining-unconfigured', 'MAX_AGENTS_PER_IDENTITY is not a whole number');
      }
      // The count and the reservation are one statement, so parallel requests cannot pass the cap.
      const createdAt = Date.now();
      const reserved = await c.env.DB.prepare(
        'INSERT INTO unyt_agents (agent_key, did, created_at) SELECT ?1, ?2, ?3 ' +
          'WHERE (SELECT COUNT(*) FROM unyt_agents WHERE did = ?2) < ?4 ON CONFLICT (agent_key) DO NOTHING',
      )
        .bind(agentKey, did, createdAt, max)
        .run();
      created = reserved.meta.changes === 1;
      row = created ? { agentKey, did, session: null, provision: null, createdAt } : await held();
      if (!row) throw new UnytJoinError(409, 'agent-limit', `this identity already has ${max} agent keys`);
      if (row.provision && !signer) return kept(row.provision);
    }

    if (signer) {
      // The signer needs no session and keeps no proof: the row only holds the key's place under the cap,
      // and the proof is signed again at each request, so a new UNYT_DNA_HASH or a change of the mode
      // never leaves an old proof behind. A signing that fails frees a place this request took.
      return c.json(
        await provisionSelf(signer, agentKey).catch(async (e: unknown) => {
          if (created) await db.delete(unytAgents).where(and(mine, isNull(unytAgents.session), isNull(unytAgents.provision)));
          throw e;
        }),
        200,
      );
    }
    if (!config) throw new UnytJoinError(503, 'joining-unconfigured', 'not configured: JOINING_SERVICE_URL');

    let session = row.session;
    if (!session) {
      try {
        session = await joinAgent(config, fetcher, agentKey, email, did, new Date());
      } catch (e) {
        // A failed join uses up nothing: its reservation goes.
        await db.delete(unytAgents).where(and(mine, isNull(unytAgents.session)));
        if (!(e instanceof UnytJoinError && e.code === 'agent-already-joined')) throw e;
        // A parallel request of the same identity may have joined the key first.
        const raced = await held();
        if (raced?.provision) return kept(raced.provision);
        if (!raced?.session) throw e;
        session = raced.session;
      }
      // Kept before the provision call, so a failed provision is retried without a second join;
      // an upsert, as a parallel failed join of the same identity may have deleted the reservation.
      await db
        .insert(unytAgents)
        .values({ agentKey, did, session, createdAt: Date.now() })
        .onConflictDoUpdate({ target: unytAgents.agentKey, set: { session }, setWhere: eq(unytAgents.did, did) });
    }

    const proof = await fetchProvision(config, fetcher, session);
    await db.update(unytAgents).set({ provision: JSON.stringify(proof) }).where(mine);
    return c.json(proof, 200);
  });

  return routes;
}
