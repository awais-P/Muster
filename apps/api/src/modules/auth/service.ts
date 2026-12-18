import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { sign } from 'hono/jwt';
import type { Deps } from '../../context';
import { authSessions, emailTokens, users, type User } from '../../db/schema';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, unauthenticated } from '../../lib/errors';

export const ACCESS_TTL_S = 15 * 60;

/** Sessions revoked within the access-token lifetime: their tokens must keep failing, even after a restart. */
export async function loadRevokedSessions(deps: Pick<Deps, 'db' | 'revokedSessions'>) {
  const rows = await deps.db.select({ id: authSessions.id }).from(authSessions)
    .where(gt(authSessions.revokedAt, new Date(Date.now() - ACCESS_TTL_S * 1000 - 60_000)));
  deps.revokedSessions.clear();
  for (const r of rows) deps.revokedSessions.add(r.id);
}
const REFRESH_TTL_MS = 30 * 24 * 3600_000;
const RACE_WINDOW_MS = 10_000;
export const REFRESH_COOKIE = 'muster_rt';
const COOKIE_PATH = '/api/v1/auth';

export type PublicUser = { id: string; email: string; fullName: string; avatarUrl: string | null; emailVerified: boolean };
export const publicUser = (u: User): PublicUser => ({
  id: u.id, email: u.email, fullName: u.fullName, avatarUrl: u.avatarUrl, emailVerified: !!u.emailVerifiedAt,
});

export function signAccessToken(deps: Deps, userId: string, sessionId: string) {
  const now = Math.floor(Date.now() / 1000);
  return sign({ sub: userId, sid: sessionId, iat: now, exp: now + ACCESS_TTL_S }, deps.config.jwtSecret, 'HS256');
}

function setRefreshCookie(c: Context, deps: Deps, token: string, persistent = true) {
  setCookie(c, REFRESH_COOKIE, token, {
    httpOnly: true, sameSite: 'Strict', secure: deps.config.secureCookies, path: COOKIE_PATH,
    ...(persistent ? { maxAge: REFRESH_TTL_MS / 1000 } : {}), // no maxAge = ends with the browser session
  });
}
export const clearRefreshCookie = (c: Context, deps: Deps) =>
  deleteCookie(c, REFRESH_COOKIE, { path: COOKIE_PATH, secure: deps.config.secureCookies });
export const readRefreshCookie = (c: Context) => getCookie(c, REFRESH_COOKIE);

/** Creates a session row, sets the refresh cookie and returns a fresh access token. */
export async function startSession(c: Context, deps: Deps, userId: string, ip: string, remember = true) {
  const refresh = randomToken();
  const [session] = await deps.db.insert(authSessions).values({
    userId,
    refreshTokenHash: sha256(refresh),
    userAgent: c.req.header('user-agent')?.slice(0, 400) ?? null,
    ip,
    persistent: remember,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
  }).returning({ id: authSessions.id });
  setRefreshCookie(c, deps, refresh, remember);
  return signAccessToken(deps, userId, session!.id);
}

/**
 * Rotates the refresh token. Presenting an already-rotated token is treated as theft and revokes
 * the session — unless it was rotated in the last 10 s (two tabs refreshing at once), which
 * returns REFRESH_RACE so the client simply retries with the new cookie.
 */
export async function rotateSession(c: Context, deps: Deps) {
  const token = readRefreshCookie(c);
  if (!token) throw unauthenticated();
  const hash = sha256(token);
  const now = new Date();

  const [current] = await deps.db.select().from(authSessions)
    .where(and(eq(authSessions.refreshTokenHash, hash), isNull(authSessions.revokedAt), gt(authSessions.expiresAt, now)))
    .limit(1);

  if (current) {
    const next = randomToken();
    // Compare-and-swap on the token hash: of two concurrent refreshes with the same token, exactly one rotates;
    // the other falls through to the "just rotated" path below.
    const won = await deps.db.update(authSessions)
      .set({ refreshTokenHash: sha256(next), prevTokenHash: hash, rotatedAt: now, lastUsedAt: now })
      .where(and(eq(authSessions.id, current.id), eq(authSessions.refreshTokenHash, hash), isNull(authSessions.revokedAt)))
      .returning({ id: authSessions.id });
    if (won.length) {
      setRefreshCookie(c, deps, next, current.persistent);
      return signAccessToken(deps, current.userId, current.id);
    }
  }

  const [stale] = await deps.db.select().from(authSessions).where(eq(authSessions.prevTokenHash, hash)).limit(1);
  if (stale && !stale.revokedAt) {
    if (stale.rotatedAt && now.getTime() - stale.rotatedAt.getTime() < RACE_WINDOW_MS) {
      throw new AppError(409, 'REFRESH_RACE', 'Session was just refreshed; retry');
    }
    await revokeSession(deps, stale.id); // reuse of an old token: assume it was stolen
  }
  clearRefreshCookie(c, deps);
  throw unauthenticated('Your session has expired');
}

export async function revokeSession(deps: Deps, sessionId: string) {
  await deps.db.update(authSessions).set({ revokedAt: new Date() })
    .where(and(eq(authSessions.id, sessionId), isNull(authSessions.revokedAt)));
  deps.revokedSessions.add(sessionId);
}

export async function revokeAllSessions(deps: Deps, userId: string, exceptSessionId?: string) {
  const rows = await deps.db.update(authSessions).set({ revokedAt: new Date() })
    .where(and(
      eq(authSessions.userId, userId),
      isNull(authSessions.revokedAt),
      exceptSessionId ? ne(authSessions.id, exceptSessionId) : undefined,
    ))
    .returning({ id: authSessions.id });
  for (const r of rows) deps.revokedSessions.add(r.id);
  return rows.length;
}

const EMAIL_TOKEN_TTL = { verify_email: 24 * 3600_000, reset_password: 30 * 60_000 } as const;

/** Creates a single-use email token (older unused tokens of the same purpose are invalidated). */
export async function issueEmailToken(deps: Deps, userId: string, purpose: keyof typeof EMAIL_TOKEN_TTL) {
  const token = randomToken();
  const now = new Date();
  await deps.db.update(emailTokens).set({ usedAt: now })
    .where(and(eq(emailTokens.userId, userId), eq(emailTokens.purpose, purpose), isNull(emailTokens.usedAt)));
  await deps.db.insert(emailTokens).values({
    userId, purpose, tokenHash: sha256(token), expiresAt: new Date(now.getTime() + EMAIL_TOKEN_TTL[purpose]),
  });
  return token;
}

/** Marks a valid token as used and returns its user id, or throws TOKEN_INVALID. */
export async function consumeEmailToken(deps: Deps, token: string, purpose: keyof typeof EMAIL_TOKEN_TTL) {
  const now = new Date();
  const [row] = await deps.db.update(emailTokens).set({ usedAt: now })
    .where(and(eq(emailTokens.tokenHash, sha256(token)), eq(emailTokens.purpose, purpose), isNull(emailTokens.usedAt), gt(emailTokens.expiresAt, now)))
    .returning({ userId: emailTokens.userId });
  if (!row) throw new AppError(400, 'TOKEN_INVALID', 'This link is invalid or has expired');
  return row.userId;
}

export async function sendVerificationEmail(deps: Deps, user: Pick<User, 'id' | 'email' | 'fullName'>) {
  const token = await issueEmailToken(deps, user.id, 'verify_email');
  const link = `${deps.config.appUrl}/verify-email?token=${token}`;
  await deps.mailer.send({
    to: user.email,
    subject: 'Verify your email for Muster',
    text: `Hi ${user.fullName},\n\nConfirm your email address: ${link}\n\nThe link is valid for 24 hours.`,
    link,
  });
}

export async function findUserByEmail(deps: Deps, email: string) {
  const [u] = await deps.db.select().from(users).where(eq(users.email, email)).limit(1);
  return u;
}
