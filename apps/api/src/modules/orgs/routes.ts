import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { createOrgSchema, ROLE_RANK, slugSchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { invitations, memberships, organizations, users } from '../../db/schema';
import { conflict, forbidden } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';

const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === '23505' || err?.cause?.code === '23505';
};

/** /orgs — creating organizations (FR-1.2). */
export const orgRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps))
    .get('/slug-available', validate('query', z.object({ slug: z.string() })), async (c) => {
      const parsed = slugSchema.safeParse(c.req.valid('query').slug);
      if (!parsed.success) return c.json({ available: false, reason: parsed.error.issues[0]?.message ?? 'Invalid' });
      const [row] = await deps.db.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, parsed.data)).limit(1);
      return c.json({ available: !row, reason: row ? 'Already taken' : null });
    })

    .post('/', validate('json', createOrgSchema), async (c) => {
      const input = c.req.valid('json');
      try {
        const org = await deps.db.transaction(async (tx) => {
          const [o] = await tx.insert(organizations).values({
            name: input.name, slug: input.slug, timezone: input.timezone,
            workDays: input.workDays, workStart: input.workStart, workEnd: input.workEnd,
          }).returning({ id: organizations.id, name: organizations.name, slug: organizations.slug });
          await tx.insert(memberships).values({ orgId: o!.id, userId: c.var.auth.userId, role: 'owner' });
          return o!;
        });
        return c.json({ organization: { ...org, role: 'owner' as const } }, 201);
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('That URL is already taken', { slug: 'Already taken' });
        throw e;
      }
    });

/** /o/:slug — organization home, members and the setup checklist (FR-1.3). */
export const orgScopedRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))
    .get('/', async (c) => {
      const { org, membership } = c.var.member;
      const [[details], [memberCount], [inviteCount]] = await Promise.all([
        deps.db.select().from(organizations).where(eq(organizations.id, org.id)).limit(1),
        deps.db.select({ n: count() }).from(memberships).where(and(eq(memberships.orgId, org.id), eq(memberships.status, 'active'))),
        deps.db.select({ n: count() }).from(invitations).where(and(eq(invitations.orgId, org.id), isNull(invitations.revokedAt))),
      ]);
      const d = details!;
      const invited = (memberCount?.n ?? 0) > 1 || (inviteCount?.n ?? 0) > 0;
      return c.json({
        organization: {
          id: d.id, name: d.name, slug: d.slug, timezone: d.timezone, workDays: d.workDays,
          workStart: d.workStart.slice(0, 5), workEnd: d.workEnd.slice(0, 5), createdAt: d.createdAt,
        },
        membership,
        memberCount: memberCount?.n ?? 0,
        checklist: {
          dismissed: !!d.settings.checklistDismissed,
          items: [
            { key: 'invite', label: 'Invite your team', done: invited, available: true },
            { key: 'team', label: 'Create your first team', done: false, available: false },
            { key: 'project', label: 'Create a project from a pipeline template', done: false, available: false },
            { key: 'assign', label: 'Assign the first task', done: false, available: false },
          ],
        },
      });
    })

    .patch('/checklist', validate('json', z.object({ dismissed: z.boolean() })), async (c) => {
      const { org, membership } = c.var.member;
      if (ROLE_RANK[membership.role] < ROLE_RANK.admin) throw forbidden();
      await deps.db.update(organizations)
        .set({ settings: sql`${organizations.settings} || ${JSON.stringify({ checklistDismissed: c.req.valid('json').dismissed })}::jsonb`, updatedAt: new Date() })
        .where(eq(organizations.id, org.id));
      return c.json({ ok: true });
    })

    .get('/members', async (c) => {
      const rows = await deps.db
        .select({
          id: memberships.id, userId: users.id, fullName: users.fullName, email: users.email, avatarUrl: users.avatarUrl,
          role: memberships.role, status: memberships.status, jobTitle: memberships.jobTitle, joinedAt: memberships.joinedAt,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.orgId, c.var.member.org.id))
        .orderBy(asc(users.fullName))
        .limit(500);
      rows.sort((a, b) => ROLE_RANK[b.role] - ROLE_RANK[a.role]);
      return c.json({ members: rows });
    });
