import { createRoute, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv, Env } from '../env';
import { AppError } from '../lib/errors';
import { getClientIp, rateLimit } from '../middleware/rate-limit';
import { createOpenAPIApp } from '../openapi';
import { appOrigins, closedBetaFree, getIndexDid, type IndexDeps } from './deps';
import { indexHealth } from './health';
import {
  getHost,
  listHosts,
  lookupHost,
  ownListing,
  publishListing,
  withdrawListing,
} from './listings';
import { authenticate, closeSession, issueChallenge, openSession } from './signin';
import type { ListingDraft } from './types';

const TAG = 'Hosting index';
const INDEX_VERSION = '1';

const ListedModelSchema = z.object({
  name: z.string().min(1).max(100),
  kind: z.enum(['llm', 'embedding', 'transcription']),
});
const PricingItemSchema = z.object({
  description: z.string().min(1).max(100),
  priceInHOT: z.number().finite().nonnegative(),
  unit: z.literal('credits'),
});
const ListingDraftSchema = z.object({
  name: z.string().min(1).max(60),
  description: z.string().max(500),
  location: z.string().min(1).max(80),
  url: z.string().min(1).max(300),
  aiModels: z.array(ListedModelSchema).max(100),
  rates: z.array(PricingItemSchema).max(100),
});

const AnyBody = z.record(z.string(), z.unknown());
const AnyJson = z.any();

type C = Context<AppEnv>;

/** Per-bearer-token limiter key (the index's own session token; never logged). */
const byToken = (prefix: string) => (c: any) =>
  `${prefix}:${c.req.header('Authorization') ?? getClientIp(c)}`;

/**
 * The hosting index route group (AR-07 4.14.1), mounted at /v1/index. Deps are
 * passed in so tests can supply their own store, host and clock.
 */
export function createIndexRoutes(getDeps: (env: Env) => IndexDeps) {
  const app = createOpenAPIApp();
  const deps = (c: C) => getDeps(c.env);

  // ── Public reads: CORS for app origins only, noindex (R46) ──────────
  const readCors = cors({
    origin: (origin, c) => (origin && appOrigins((c as C).env).includes(origin) ? origin : null),
    allowMethods: ['GET', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
    maxAge: 86400,
  });
  for (const path of ['/hosts', '/hosts/*', '/lookup']) {
    app.use(path, readCors);
    app.use(path, async (c, next) => {
      await next();
      c.header('X-Robots-Tag', 'noindex');
    });
    app.use(path, rateLimit({ max: 60, windowSeconds: 60, keyFn: (c) => `index-read:${getClientIp(c)}` }));
  }
  app.use('/info', rateLimit({ max: 60, windowSeconds: 60, keyFn: (c) => `index-info:${getClientIp(c)}` }));
  app.use('/challenge', rateLimit({ max: 30, windowSeconds: 60, keyFn: (c) => `index-challenge:${getClientIp(c)}` }));
  // Per key the limit would need the body; the per-address limit is the tighter of the two here.
  app.use('/session', rateLimit({ max: 10, windowSeconds: 60, keyFn: (c) => `index-session:${getClientIp(c)}` }));
  app.use('/me', rateLimit({ max: 60, windowSeconds: 60, keyFn: byToken('index-me') }));
  app.use('/listing', rateLimit({ max: 10, windowSeconds: 3600, keyFn: byToken('index-listing') }));

  // ── GET /info ───────────────────────────────────────────────────────
  app.openapi(
    createRoute({
      method: 'get',
      path: '/info',
      tags: [TAG],
      summary: 'The index identity',
      responses: { 200: { description: 'Index info', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) =>
      c.json({ indexDid: await getIndexDid(c.env), version: INDEX_VERSION, closedBetaFree: closedBetaFree(c.env) }, 200),
  );

  // ── POST /challenge ─────────────────────────────────────────────────
  app.openapi(
    createRoute({
      method: 'post',
      path: '/challenge',
      tags: [TAG],
      summary: 'Ask for a sign-in challenge for a device key',
      request: { body: { content: { 'application/json': { schema: AnyBody } }, required: true } },
      responses: { 200: { description: 'Challenge', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => {
      const { key } = c.req.valid('json');
      if (typeof key !== 'string') throw new AppError(400, 'malformed', 'key must be a multikey string');
      return c.json(await issueChallenge(c.env, deps(c), key), 200);
    },
  );

  // ── POST /session, DELETE /session ──────────────────────────────────
  app.openapi(
    createRoute({
      method: 'post',
      path: '/session',
      tags: [TAG],
      summary: 'Sign in with a signed KeyStatement',
      request: { body: { content: { 'application/json': { schema: AnyBody } }, required: true } },
      responses: { 200: { description: 'Session', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => c.json(await openSession(c.env, deps(c), c.req.valid('json').proof), 200),
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/session',
      tags: [TAG],
      summary: 'End the session',
      responses: { 204: { description: 'Ended' } },
    }),
    async (c) => {
      const auth = c.req.header('Authorization');
      await authenticate(c.env, deps(c), auth);
      await closeSession(c.env, auth!.slice(7).trim());
      return c.body(null, 204);
    },
  );

  // ── GET /me ─────────────────────────────────────────────────────────
  app.openapi(
    createRoute({
      method: 'get',
      path: '/me',
      tags: [TAG],
      summary: 'The signed-in operator and its listing',
      responses: { 200: { description: 'Operator', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => {
      const session = await authenticate(c.env, deps(c), c.req.header('Authorization'));
      // `proof` stays null: membrane proofs are not part of this index slice.
      return c.json({ scid: session.scid, allowed: true, listing: await ownListing(c.env, deps(c), session), proof: null }, 200);
    },
  );

  // ── PUT /listing, DELETE /listing ───────────────────────────────────
  app.openapi(
    createRoute({
      method: 'put',
      path: '/listing',
      tags: [TAG],
      summary: 'Publish or update the listing for the signed-in device key',
      request: { body: { content: { 'application/json': { schema: AnyJson } }, required: true } },
      responses: { 200: { description: 'Listing', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => {
      const session = await authenticate(c.env, deps(c), c.req.header('Authorization'));
      const parsed = ListingDraftSchema.safeParse(c.req.valid('json'));
      if (!parsed.success) {
        throw new AppError(422, 'bad-field', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      }
      return c.json(await publishListing(c.env, deps(c), session, parsed.data as ListingDraft), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/listing',
      tags: [TAG],
      summary: 'Withdraw the listing',
      responses: { 200: { description: 'Withdrawn', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => {
      const session = await authenticate(c.env, deps(c), c.req.header('Authorization'));
      await withdrawListing(c.env, deps(c), session);
      return c.json({ state: 'withdrawn' }, 200);
    },
  );

  // ── GET /hosts, /hosts/{listingId}, /lookup ─────────────────────────
  app.openapi(
    createRoute({
      method: 'get',
      path: '/hosts',
      tags: [TAG],
      summary: 'Hosts for app origins',
      request: { query: z.object({ admitsGuests: z.enum(['true', 'false']).optional() }) },
      responses: { 200: { description: 'Listed hosts', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => {
      const { admitsGuests } = c.req.valid('query');
      return c.json(
        await listHosts(c.env, deps(c), admitsGuests === undefined ? {} : { admitsGuests: admitsGuests === 'true' }),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/hosts/{listingId}',
      tags: [TAG],
      summary: 'One listed host',
      request: { params: z.object({ listingId: z.string().min(1).max(64) }) },
      responses: { 200: { description: 'Host', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => c.json(await getHost(c.env, deps(c), c.req.valid('param').listingId), 200),
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/lookup',
      tags: [TAG],
      summary: 'Is this executor listed?',
      request: { query: z.object({ executorDid: z.string().min(1).max(200) }) },
      responses: { 200: { description: 'Lookup', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => c.json(await lookupHost(c.env, deps(c), c.req.valid('query').executorDid), 200),
  );

  // ── GET /health: no session (R52) ───────────────────────────────────
  app.openapi(
    createRoute({
      method: 'get',
      path: '/health',
      tags: [TAG],
      summary: 'Index health, for a person to read',
      responses: { 200: { description: 'Health', content: { 'application/json': { schema: AnyJson } } } },
    }),
    async (c) => c.json(await indexHealth(c.env), 200),
  );

  return app;
}
