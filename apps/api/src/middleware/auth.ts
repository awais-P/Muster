import { and, eq } from 'drizzle-orm';
import { createMiddleware } from 'hono/factory';
import { verify } from 'hono/jwt';
import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { atLeast, type Role } from '@muster/shared';
import type { AppEnv, Deps } from '../context';
import { memberships, organizations } from '../db/schema';
import { forbidden, notFound, unauthenticated } from '../lib/errors';

/** Verifies the Bearer access token. No database hit: revocations are checked in memory. */
export const requireAuth = (deps: Deps) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const header = c.req.header('authorization');
    if (!header?.startsWith('Bearer ')) throw unauthenticated();
    let payload;
    try {
      payload = await verify(header.slice(7), deps.config.jwtSecret, 'HS256');
    } catch {
      throw unauthenticated('Your session has expired');
    }
    const userId = payload.sub, sessionId = payload.sid;
    if (typeof userId !== 'string' || typeof sessionId !== 'string' || deps.revokedSessions.has(sessionId)) throw unauthenticated();
    c.set('auth', { userId, sessionId });
    await next();
  });

/**
 * Loads the caller's active membership for /o/:slug/* in one indexed query.
 * Anything outside the caller's organizations is reported as "not found" (no existence leak).
 */
export const requireMember = (deps: Deps, minRole: Role = 'member') =>
  createMiddleware<AppEnv>(async (c, next) => {
    const slug = c.req.param('slug');
    if (!slug) throw notFound();
    const [row] = await deps.db
      .select({
        orgId: organizations.id, orgName: organizations.name, orgSlug: organizations.slug,
        membershipId: memberships.id, role: memberships.role,
      })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(and(eq(organizations.slug, slug), eq(memberships.userId, c.var.auth.userId), eq(memberships.status, 'active')))
      .limit(1);
    if (!row) throw notFound('Organization not found');
    if (!atLeast(row.role, minRole)) throw forbidden();
    c.set('member', { org: { id: row.orgId, name: row.orgName, slug: row.orgSlug }, membership: { id: row.membershipId, role: row.role } });
    await next();
  });

export function clientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const fwd = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (fwd) return fwd;
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
