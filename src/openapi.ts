import { OpenAPIHono, z } from '@hono/zod-openapi';
import type { AppEnv } from './env';

/**
 * Create an OpenAPIHono app whose validation failures use the same
 * `{ error: { code, message } }` shape as the error handler.
 */
export function createOpenAPIApp(): OpenAPIHono<AppEnv> {
  return new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const messages = result.error.issues
          .map((issue) => {
            const path = issue.path?.length ? `${issue.path.join('.')}: ` : '';
            return `${path}${issue.message}`;
          })
          .join('; ');
        return c.json({ error: { code: 'VALIDATION', message: messages } }, 400);
      }
    },
  });
}

export const ErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: 'VALIDATION_ERROR' }),
      message: z.string().openapi({ example: 'Invalid input' }),
    }),
  })
  .openapi('ErrorResponse');
