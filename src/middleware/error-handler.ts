import type { ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { AppError, RateLimitError } from '../lib/errors';
import type { AppEnv } from '../env';

export const errorHandler: ErrorHandler<AppEnv> = (err, c) => {
  const correlationId = c.get('correlationId') ?? 'unknown';

  if (err instanceof RateLimitError) {
    c.header('Retry-After', String(err.retryAfter));
    return c.json(
      {
        error: { code: err.code, message: err.message },
        correlationId,
      },
      429,
    );
  }

  if (err instanceof AppError) {
    return c.json(
      {
        error: { code: err.code, message: err.message },
        correlationId,
      },
      err.status as any,
    );
  }

  // The body of a request that is not JSON: the validator throws a 400 HTTPException.
  if (err instanceof HTTPException && err.status === 400) {
    return c.json(
      { error: { code: 'VALIDATION', message: 'Malformed JSON in request body' }, correlationId },
      400,
    );
  }

  // A body that is not `application/json` (a form, plain text, none): the route's media type gate throws a 415.
  if (err instanceof HTTPException && err.status === 415) {
    return c.json(
      { error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'The body must be application/json' }, correlationId },
      415,
    );
  }

  // Log the class and code only. The message of a database error holds the SQL and its
  // parameters (address HMAC, DID, code hash), so it never goes to the log.
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'unhandled error',
      correlationId,
      error: errorSummary(err),
    }),
  );
  return c.json(
    {
      error: { code: 'INTERNAL', message: 'Internal server error' },
      correlationId,
    },
    500,
  );
};

function errorSummary(err: unknown): { name: string; code?: string; cause?: { name: string; code?: string } } {
  const describe = (e: unknown): { name: string; code?: string } => {
    if (!(e instanceof Error)) return { name: typeof e };
    const code = (e as { code?: unknown }).code;
    return typeof code === 'string' ? { name: e.name, code } : { name: e.name };
  };
  const summary = describe(err);
  const cause = err instanceof Error ? err.cause : undefined;
  return cause === undefined ? summary : { ...summary, cause: describe(cause) };
}
