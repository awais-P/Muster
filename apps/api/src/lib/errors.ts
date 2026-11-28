import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ApiErrorBody } from '@muster/shared';

export class AppError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
  toBody(): ApiErrorBody {
    return { error: { code: this.code, message: this.message, ...(this.fields ? { fields: this.fields } : {}) } };
  }
}

export const notFound = (what = 'Not found') => new AppError(404, 'NOT_FOUND', what);
export const forbidden = (msg = 'You do not have permission to do that') => new AppError(403, 'FORBIDDEN', msg);
export const unauthenticated = (msg = 'Please sign in') => new AppError(401, 'UNAUTHENTICATED', msg);
export const conflict = (msg: string, fields?: Record<string, string>) => new AppError(409, 'CONFLICT', msg, fields);
export const badRequest = (msg: string, fields?: Record<string, string>) => new AppError(400, 'VALIDATION', msg, fields);

export function validationBody(err: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> }): ApiErrorBody {
  const fields: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.map(String).join('.') || '_';
    fields[key] ??= issue.message;
  }
  return { error: { code: 'VALIDATION', message: 'Please check the highlighted fields', fields } };
}
