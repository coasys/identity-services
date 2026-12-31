import { lt } from 'drizzle-orm';
import { getDb } from '../db';
import { captchaSpent } from '../db/schema';
import type { Env } from '../env';
import { sha256 } from './hash';
import { captchaBinding, type CaptchaProvider } from './provider';

/** How long a used token is remembered: longer than any provider accepts one. */
const SPENT_TTL_MS = 30 * 60 * 1000;

/** What the client sends: the provider's token, and the nonce it was made with. */
export interface CaptchaAnswer {
  token: string;
  nonce: string;
}

export type CaptchaRefusal = 'captcha-required' | 'captcha-invalid' | 'captcha-unavailable';

/**
 * Checks and spends `answer` for `did`: null when it is good. It knows nothing of the email
 * address, so a refusal cannot tell anything about one.
 */
export async function checkCaptcha(
  env: Env,
  provider: CaptchaProvider | null,
  answer: CaptchaAnswer | undefined,
  did: string,
): Promise<CaptchaRefusal | null> {
  if (!provider) return null;
  if (!answer) return 'captcha-required';

  const verdict = await provider.verify(answer.token, await captchaBinding(did, answer.nonce));
  if (verdict.kind !== 'ok') {
    const level = verdict.kind === 'unavailable' ? 'error' : 'info';
    console[level](JSON.stringify({ level, msg: `captcha ${verdict.kind}`, reason: verdict.reason }));
    return `captcha-${verdict.kind}`;
  }
  if (provider.uniqueTokens && !(await spend(env, answer.token))) return 'captcha-invalid';
  return null;
}

/** Records `token` as used; false when it already was. One statement, so parallel uses cannot both pass. */
async function spend(env: Env, token: string): Promise<boolean> {
  const tokenHash = Array.from(await sha256(token), (b) => b.toString(16).padStart(2, '0')).join('');
  const inserted = await getDb(env.DB)
    .insert(captchaSpent)
    .values({ tokenHash, expiresAt: Date.now() + SPENT_TTL_MS })
    .onConflictDoNothing()
    .returning({ tokenHash: captchaSpent.tokenHash });
  return inserted.length === 1;
}

/** Forgets used tokens that no provider accepts any more (cron). */
export async function purgeCaptcha(env: Env): Promise<void> {
  await getDb(env.DB).delete(captchaSpent).where(lt(captchaSpent.expiresAt, Date.now()));
}
