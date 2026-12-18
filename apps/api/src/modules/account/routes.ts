import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { updateProfileSchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { authSessions, memberships, organizations, users } from '../../db/schema';
import { notFound, unauthenticated } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth } from '../../middleware/auth';
import { publicUser, revokeAllSessions, revokeSession } from '../auth/service';

/** /me — the signed-in user, their organizations (FR-1.9) and their devices (FR-1.8). */
export const accountRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps))
    .get('/', async (c) => {
      const { userId } = c.var.auth;
      // Two small indexed queries in parallel — one round trip of latency.
      const [[user], orgs] = await Promise.all([
        deps.db.select().from(users).where(eq(users.id, userId)).limit(1),
        deps.db
          .select({ id: organizations.id, name: organizations.name, slug: organizations.slug, role: memberships.role, membershipId: memberships.id })
          .from(memberships)
          .innerJoin(organizations, eq(organizations.id, memberships.orgId))
          .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))
          .orderBy(asc(organizations.name)),
      ]);
      if (!user) throw unauthenticated();
      return c.json({ user: publicUser(user), organizations: orgs });
    })

    .patch('/', validate('json', updateProfileSchema), async (c) => {
      const [user] = await deps.db.update(users).set({ fullName: c.req.valid('json').fullName, updatedAt: new Date() })
        .where(eq(users.id, c.var.auth.userId)).returning();
      return c.json({ user: publicUser(user!) });
    })

    .get('/sessions', async (c) => {
      const rows = await deps.db
        .select({ id: authSessions.id, userAgent: authSessions.userAgent, ip: authSessions.ip, createdAt: authSessions.createdAt, lastUsedAt: authSessions.lastUsedAt })
        .from(authSessions)
        .where(and(eq(authSessions.userId, c.var.auth.userId), isNull(authSessions.revokedAt), gt(authSessions.expiresAt, new Date())))
        .orderBy(desc(authSessions.lastUsedAt))
        .limit(50);
      return c.json({ sessions: rows.map((s) => ({ ...s, current: s.id === c.var.auth.sessionId })) });
    })

    .delete('/sessions/:id', async (c) => {
      const id = c.req.param('id');
      const [s] = await deps.db.select({ id: authSessions.id }).from(authSessions)
        .where(and(eq(authSessions.id, id), eq(authSessions.userId, c.var.auth.userId))).limit(1);
      if (!s) throw notFound('Session not found');
      await revokeSession(deps, s.id);
      return c.json({ ok: true });
    })

    // "Sign out everywhere else" — keeps the current device signed in.
    .post('/sessions/revoke-others', async (c) => {
      const revoked = await revokeAllSessions(deps, c.var.auth.userId, c.var.auth.sessionId);
      return c.json({ revoked });
    });
