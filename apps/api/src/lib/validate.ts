import { zValidator } from '@hono/zod-validator';
import type { ZodType } from 'zod';
import { validationBody } from './errors';

type Target = 'json' | 'query' | 'param';

/** zod-validator that answers with Muster's error shape: { error: { code: 'VALIDATION', fields } }. */
export const validate = <T extends ZodType, K extends Target>(target: K, schema: T) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) return c.json(validationBody(result.error), 400);
  });
