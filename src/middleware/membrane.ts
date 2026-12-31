import { createMiddleware } from 'hono/factory';
import { initSync, verifyMembrane } from '@coasys/identity-wasm';
import wasm from '@coasys/identity-wasm/identity_bg.wasm';
import type { AppEnv, MembranePass } from '../env';
import { AppError } from '../lib/errors';

/**
 * The Coasys membrane (section 18 of ad4m `docs-src/identity/did-scid-coasys-1.md`): the header
 * `X-Coasys-Membrane` carries a pass the identity store signed for a vouched identity, and the
 * signature of this one request by the device key the pass names. The rule is the Rust code of
 * ad4m `ad4m-identity-core/src/membrane.rs`, run as `@coasys/identity-wasm`, the same check the
 * link server and the bootstrap store gateway run.
 */
export const MEMBRANE_HEADER = 'X-Coasys-Membrane';

let loaded = false;
function load(): void {
  if (loaded) return;
  initSync({ module: wasm });
  loaded = true;
}

/** `401 membrane-required` (no header) or `401 membrane-invalid` (the message names the failed check). */
export class MembraneError extends AppError {
  constructor(code: 'membrane-required' | 'membrane-invalid', message: string) {
    super(401, code, message);
    this.name = 'MembraneError';
  }
}

/** The multikeys of `STORE_KEYS`: comma-separated, blanks dropped. */
export function parseStoreKeys(list: string | undefined): string[] {
  return (list ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
}

/**
 * Checks the membrane of the request and sets `membranePass`. The body is read once, as raw
 * bytes, for its hash; a later `c.req.json()` or the route's validator parses the same bytes.
 * Without store keys every request fails: the check is never skipped. `now` is unix seconds.
 */
export function requireMembrane(now: () => number = () => Math.floor(Date.now() / 1000)) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const header = c.req.header(MEMBRANE_HEADER);
    if (!header) throw new MembraneError('membrane-required', `the ${MEMBRANE_HEADER} header is missing`);
    const storeKeys = parseStoreKeys(c.env.STORE_KEYS);
    if (storeKeys.length === 0) throw new MembraneError('membrane-invalid', 'no store keys are configured (STORE_KEYS)');
    const url = new URL(c.req.url);
    const body = new Uint8Array(await c.req.arrayBuffer());
    load();
    let pass: MembranePass;
    try {
      pass = verifyMembrane(header, url.host, c.req.method, url.pathname, body, now(), storeKeys) as MembranePass;
    } catch (e) {
      const thrown = e as { reason?: unknown; detail?: unknown } | null;
      const reason = typeof thrown?.reason === 'string' ? thrown.reason : 'malformed';
      const detail = typeof thrown?.detail === 'string' ? thrown.detail : reason;
      throw new MembraneError('membrane-invalid', `${reason}: ${detail}`);
    }
    c.set('membranePass', pass);
    await next();
  });
}
