import { createRoute, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { checkCaptcha } from '../captcha/check';
import { captchaFromEnv } from '../captcha/config';
import { CaptchaConfigError, type CaptchaProvider } from '../captcha/provider';
import type { AppEnv, Env } from '../env';
import { EmailConfigError, emailSenderFromEnv, type EmailSender } from '../lib/email-sender';
import { getClientIp, rateLimit } from '../middleware/rate-limit';
import {
  sameHex,
  sendCode,
  vouchConfig,
  VouchService,
  VouchUnavailableError,
  type VouchConfig,
} from './service';
import { createOpenAPIApp } from '../openapi';

/** 20 email-check requests (start + verify) per minute per IP.
 * The per-address caps (codes per hour, tries per code, wrong codes per day) live in the
 * vouching service; this one bounds a single client. */
const vouchEmailRateLimit = rateLimit({
  max: 20,
  windowSeconds: 60,
  keyFn: (c) => `vouch-email:${getClientIp(c)}`,
});

// ── Schemas ────────────────────────────────────────────────────────

const DidSchema = z
  .string()
  .min(5)
  .max(512)
  .regex(/^did:/, 'must be a DID')
  .openapi({ example: 'did:scid:coasys:1:zQmExample' });

const EmailSchema = z.string().trim().max(254).email().openapi({ example: 'person@example.org' });

const CaptchaSchema = z
  .object({
    token: z.string().min(1).max(2048).openapi({ description: 'The token the widget page posted' }),
    nonce: z
      .string()
      .regex(/^[A-Za-z0-9_-]{22,64}$/)
      .openapi({ description: 'The random nonce the token was made with (base64url, new for each token)' }),
  })
  .openapi('CaptchaAnswer');

const StartBodySchema = z
  .object({ email: EmailSchema, did: DidSchema, captcha: CaptchaSchema.optional() })
  .openapi('VouchStartBody');

const VerifyBodySchema = z
  .object({
    email: EmailSchema,
    did: DidSchema,
    code: z.string().min(1).max(32).openapi({ example: '123456' }),
  })
  .openapi('VouchVerifyBody');

const RedeemBodySchema = z
  .object({ token: z.string().min(1).max(256), did: DidSchema })
  .openapi('VouchRedeemBody');

const EmptySchema = z.object({}).openapi('Empty');
const TokenSchema = z
  .object({ token: z.string().openapi({ description: 'One-use token, valid 30 minutes' }) })
  .openapi('VouchToken');
const CodeRefusalSchema = z
  .object({ error: z.literal('code'), triesLeft: z.number().int() })
  .openapi('VouchWrongCode');
const VouchErrorSchema = z
  .object({ error: z.string().openapi({ example: 'expired' }) })
  .openapi('VouchError');
const KeySchema = z
  .object({
    keyId: z.string().openapi({ example: 'did:key:z6Mk…' }),
    publicKeyMultibase: z.string().openapi({ example: 'z6Mk…' }),
  })
  .openapi('VouchKey');
const VouchNoteSchema = z
  .object({
    did: z.string(),
    method: z.string().openapi({ example: 'email' }),
    time: z.number().int().openapi({ description: 'Unix seconds' }),
    voucher: z.string().openapi({ description: 'did:key of the vouching key' }),
    sig: z.string().openapi({ description: 'Ed25519 proof value under the coasys:vouch domain' }),
  })
  .openapi('VouchNote');
const RemovedSchema = z.object({ removed: z.number().int() }).openapi('VouchRemoved');

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

// ── Helpers ────────────────────────────────────────────────────────

const unavailable = (c: Context<AppEnv>, e: unknown) => {
  if (e instanceof VouchUnavailableError || e instanceof EmailConfigError || e instanceof CaptchaConfigError) {
    console.error(JSON.stringify({ level: 'error', msg: 'vouch unavailable', error: e.message }));
    return c.json({ error: 'vouch-unavailable' }, 503);
  }
  throw e;
};

function bearer(c: Context<AppEnv>): string | null {
  const header = c.req.header('Authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
}

/** Constant-time check of the bearer against one of `accepted` (nulls skipped). */
async function bearerIsOneOf(c: Context<AppEnv>, accepted: (string | null)[]): Promise<boolean> {
  const given = bearer(c);
  if (!given) return false;
  const digest = async (s: string) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  const givenHash = await digest(given);
  let ok = false;
  for (const credential of accepted) {
    if (credential && sameHex(givenHash, await digest(credential))) ok = true;
  }
  return ok;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

// ── Routes ─────────────────────────────────────────────────────────

const startRoute = createRoute({
  method: 'post',
  path: '/email/start',
  tags: ['Vouch'],
  summary: 'Send an email check code',
  description:
    'Sends a 6-digit code, valid 30 minutes, to the address. Needs a captcha token, checked before anything else. With a good one it always answers 202 after the same fixed delay, for every address, so the answer does not tell whether the address vouches an identity.',
  request: { body: { content: { 'application/json': { schema: StartBodySchema } }, required: true } },
  responses: {
    202: json(EmptySchema, 'A code is on its way (if the address exists)'),
    400: json(VouchErrorSchema, '`captcha-required`: no captcha token'),
    403: json(VouchErrorSchema, '`captcha-invalid`: the token is forged, expired, used, or for another DID; get a new one'),
    503: json(
      VouchErrorSchema,
      '`captcha-unavailable`: the captcha provider does not answer, try again later; `vouch-unavailable`: vouching, mail or the captcha is not configured',
    ),
  },
});

const verifyRoute = createRoute({
  method: 'post',
  path: '/email/verify',
  tags: ['Vouch'],
  summary: 'Check the code and get a one-use token',
  request: { body: { content: { 'application/json': { schema: VerifyBodySchema } }, required: true } },
  responses: {
    200: json(TokenSchema, 'The code is right: a one-use token, valid 30 minutes'),
    400: json(CodeRefusalSchema, 'Wrong code'),
    409: json(VouchErrorSchema, '`already-vouched`: the address vouches another identity'),
    410: json(VouchErrorSchema, '`expired`: no code in progress, or it expired'),
    429: json(
      VouchErrorSchema,
      '`tries`: five wrong codes for this code (start again), or 20 for the address in 24 hours (wait)',
    ),
    503: json(VouchErrorSchema, 'Vouching is not configured'),
  },
});

const keyRoute = createRoute({
  method: 'get',
  path: '/key',
  tags: ['Vouch'],
  summary: 'The vouching key',
  description: 'The Ed25519 multikey that signs vouching notes; the identity store lists it in VOUCH_KEYS.',
  responses: {
    200: json(KeySchema, 'The vouching key'),
    503: json(VouchErrorSchema, 'Vouching is not configured'),
  },
});

const redeemRoute = createRoute({
  method: 'post',
  path: '/redeem',
  tags: ['Vouch'],
  summary: 'Redeem a token for a signed note (identity store only)',
  description:
    'Bearer VOUCH_STORE_CREDENTIAL (or VOUCH_STORE_CREDENTIAL_PREVIOUS during a rotation). The same token redeemed again for the same DID answers the same note.',
  request: { body: { content: { 'application/json': { schema: RedeemBodySchema } }, required: true } },
  responses: {
    200: json(VouchNoteSchema, 'The signed note'),
    401: json(VouchErrorSchema, 'Not the store credential'),
    409: json(VouchErrorSchema, 'The address already vouches another identity'),
    410: json(VouchErrorSchema, 'The token is unknown, expired, or for another DID'),
    503: json(VouchErrorSchema, 'Vouching is not configured'),
  },
});

const removeRoute = createRoute({
  method: 'delete',
  path: '/{did}',
  tags: ['Vouch'],
  summary: 'Forget the vouch of an identity (store or operator)',
  description:
    'Bearer VOUCH_STORE_CREDENTIAL or VOUCH_ADMIN_TOKEN. Removes the address → DID mapping (the address may then vouch another identity), and the DID’s tokens and checks. A note already kept by the store is not revoked by this.',
  request: { params: z.object({ did: DidSchema.openapi({ param: { name: 'did', in: 'path' } }) }) },
  responses: {
    200: json(RemovedSchema, 'How many vouches were removed (0 or 1)'),
    401: json(VouchErrorSchema, 'Neither credential'),
    503: json(VouchErrorSchema, 'Vouching is not configured'),
  },
});

/**
 * The vouching routes, mounted at `/api/vouch`. `senderFor` builds the
 * mail sender from the environment (`EMAIL_SENDER`), `captchaFor` the captcha
 * provider (`CAPTCHA`); tests pass their own.
 */
export function createVouchRoutes(
  senderFor: (env: Env) => EmailSender = emailSenderFromEnv,
  captchaFor: (env: Env) => CaptchaProvider | null = captchaFromEnv,
) {
  const routes = createOpenAPIApp();

  routes.use('/email/*', vouchEmailRateLimit);

  routes.openapi(startRoute, async (c) => {
    const { email, did, captcha } = c.req.valid('json');
    let config: VouchConfig;
    let sender: EmailSender;
    let provider: CaptchaProvider | null;
    try {
      config = await vouchConfig(c.env);
      sender = senderFor(c.env);
      provider = captchaFor(c.env);
    } catch (e) {
      return unavailable(c, e);
    }
    // Before anything that depends on the address: a refusal here says nothing about it.
    const refusal = await checkCaptcha(c.env, provider, captcha, did);
    if (refusal === 'captcha-required') return c.json({ error: refusal }, 400);
    if (refusal === 'captcha-invalid') return c.json({ error: refusal }, 403);
    if (refusal) return c.json({ error: refusal }, 503);

    const started = Date.now();
    // The same steps for every address; the mail goes out after the answer.
    const mail = await new VouchService(c.env, config).start(email, did);
    if (mail) {
      c.executionCtx.waitUntil(sendCode(sender, mail.to, mail.code));
    }
    await sleep(config.startDelayMs - (Date.now() - started));
    return c.json({}, 202);
  });

  routes.openapi(verifyRoute, async (c) => {
    const { email, did, code } = c.req.valid('json');
    let config: VouchConfig;
    try {
      config = await vouchConfig(c.env);
    } catch (e) {
      return unavailable(c, e);
    }
    const result = await new VouchService(c.env, config).verify(email, did, code);
    switch (result.kind) {
      case 'token':
        return c.json({ token: result.token }, 200);
      case 'code':
        return c.json({ error: 'code' as const, triesLeft: result.triesLeft }, 400);
      case 'tries':
        return c.json({ error: 'tries' }, 429);
      case 'expired':
        return c.json({ error: 'expired' }, 410);
      case 'already-vouched':
        return c.json({ error: 'already-vouched' }, 409);
    }
  });

  routes.openapi(keyRoute, async (c) => {
    let config: VouchConfig;
    try {
      config = await vouchConfig(c.env);
    } catch (e) {
      return unavailable(c, e);
    }
    return c.json({ keyId: config.key.did, publicKeyMultibase: config.key.multikey }, 200);
  });

  routes.openapi(redeemRoute, async (c) => {
    let config: VouchConfig;
    try {
      config = await vouchConfig(c.env);
    } catch (e) {
      return unavailable(c, e);
    }
    if (!(await bearerIsOneOf(c, config.storeCredentials))) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    const { token, did } = c.req.valid('json');
    const result = await new VouchService(c.env, config).redeem(token, did);
    switch (result.kind) {
      case 'note':
        return c.json(result.note, 200);
      case 'conflict':
        return c.json({ error: 'already-vouched' }, 409);
      case 'gone':
        return c.json({ error: 'gone' }, 410);
    }
  });

  routes.openapi(removeRoute, async (c) => {
    let config: VouchConfig;
    try {
      config = await vouchConfig(c.env);
    } catch (e) {
      return unavailable(c, e);
    }
    if (!(await bearerIsOneOf(c, [...config.storeCredentials, config.adminToken]))) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    const { did } = c.req.valid('param');
    const removed = await new VouchService(c.env, config).remove(did);
    return c.json({ removed }, 200);
  });

  return routes;
}
