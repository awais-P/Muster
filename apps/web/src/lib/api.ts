import { hc, type ClientResponse } from 'hono/client';
import type { AppType } from '@muster/api/app-type';
import type { ApiErrorBody } from '@muster/shared/client';

/** Access token lives only in memory (never localStorage). The refresh token is an httpOnly cookie. */
let accessToken: string | null = null;
export const setAccessToken = (t: string | null) => { accessToken = t; };
export const hasAccessToken = () => accessToken !== null;
export const getAccessToken = () => accessToken;

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fields: Record<string, string> = {}) {
    super(message);
  }
}

let refreshing: Promise<boolean> | null = null;

/**
 * Gets a new access token from the refresh cookie. One refresh at a time across all tabs
 * (Web Locks), and a REFRESH_RACE answer means another tab just rotated: retry once.
 */
export function refreshAccessToken(): Promise<boolean> {
  refreshing ??= (async () => {
    const run = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'same-origin' }).catch(() => null);
        if (res?.ok) {
          accessToken = ((await res.json()) as { accessToken: string }).accessToken;
          return true;
        }
        if (res?.status === 409) { await new Promise((r) => setTimeout(r, 200)); continue; }
        break;
      }
      accessToken = null;
      return false;
    };
    return 'locks' in navigator ? navigator.locks.request('muster-auth-refresh', run) : run();
  })().finally(() => { refreshing = null; });
  return refreshing;
}

const authFetch: typeof fetch = async (input, init) => {
  const send = () => {
    const headers = new Headers(init?.headers);
    if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);
    return fetch(input, { ...init, headers, credentials: 'same-origin' });
  };
  let res = await send();
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (res.status === 401 && !url.includes('/api/v1/auth/') && (await refreshAccessToken())) res = await send();
  return res;
};

export const api = hc<AppType>('/', { fetch: authFetch }).api.v1;

type Ok<R> = R extends ClientResponse<infer D, infer S, infer _F> ? (S extends 200 | 201 ? D : never) : never;

/** Awaits a typed client call, throws ApiError for non-2xx, returns the typed JSON body. */
export async function unwrap<R extends ClientResponse<unknown, number, string>>(call: Promise<R>): Promise<Ok<R>> {
  let res: R;
  try {
    res = await call;
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    let body: Partial<ApiErrorBody> = {};
    try { body = (await res.json()) as ApiErrorBody; } catch { /* not JSON */ }
    throw new ApiError(res.status, body.error?.code ?? `HTTP_${res.status}`, body.error?.message ?? 'Something went wrong', body.error?.fields ?? {});
  }
  return (await res.json()) as Ok<R>;
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
export const fieldErrors = (e: unknown): Record<string, string> => (e instanceof ApiError ? e.fields : {});
