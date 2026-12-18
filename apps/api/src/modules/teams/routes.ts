import { and, asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { atLeast, createTeamSchema, teamMemberSchema, updateTeamSchema } from '@muster/shared';
import type { AppEnv, Deps, MemberCtx } from '../../context';
import type { Tx } from '../../db/client';
import { memberships, teamMembers, teams, users } from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { loadTarget } from '../members/routes';

const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === '23505' || err?.cause?.code === '23505';
};
const nameTaken = () => conflict('A team with this name already exists', { name: 'Already used' });

async function loadTeam(db: Deps['db'] | Tx, orgId: string, id: string) {
  const [t] = await db.select().from(teams).where(and(eq(teams.id, id), eq(teams.orgId, orgId))).limit(1);
  if (!t) throw notFound('Team not found');
  return t;
}

/** A team lead must be an active Supervisor or above (spec: teams.lead_id). */
async function assertLead(db: Deps['db'] | Tx, orgId: string, leadId: string) {
  const lead = await loadTarget(db, orgId, leadId);
  if (lead.status !== 'active' || !atLeast(lead.role, 'supervisor')) {
    throw badRequest('The team lead must be an active Supervisor or above', { leadId: 'Not a supervisor' });
  }
}

/** FR-2.3: Admins manage every team; a Supervisor manages the members of teams they lead. */
const canManageMembers = (m: MemberCtx['membership'], team: { leadId: string | null }) => atLeast(m.role, 'admin') || team.leadId === m.id;
const requireAdmin = (m: MemberCtx['membership']) => { if (!atLeast(m.role, 'admin')) throw forbidden('Only Owners and Admins can manage teams'); };

/** /o/:slug/teams (Module 2, FR-2.3). */
export const teamRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    .get('/', async (c) => {
      const { org } = c.var.member;
      const [list, links] = await Promise.all([
        deps.db.select({ id: teams.id, name: teams.name, description: teams.description, leadId: teams.leadId, createdAt: teams.createdAt })
          .from(teams).where(eq(teams.orgId, org.id)).orderBy(asc(teams.name)),
        deps.db.select({ teamId: teamMembers.teamId, membershipId: teamMembers.membershipId, fullName: users.fullName })
          .from(teamMembers).innerJoin(teams, eq(teams.id, teamMembers.teamId))
          .innerJoin(memberships, eq(memberships.id, teamMembers.membershipId)).innerJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(teams.orgId, org.id), eq(memberships.status, 'active'))).orderBy(asc(users.fullName)),
      ]);
      return c.json({
        teams: list.map((t) => ({ ...t, members: links.filter((l) => l.teamId === t.id).map(({ membershipId, fullName }) => ({ membershipId, fullName })) })),
      });
    })

    .post('/', validate('json', createTeamSchema), async (c) => {
      const { org, membership } = c.var.member;
      requireAdmin(membership);
      const input = c.req.valid('json');
      try {
        const team = await deps.db.transaction(async (tx) => {
          if (input.leadId) await assertLead(tx, org.id, input.leadId);
          const [t] = await tx.insert(teams).values({ orgId: org.id, name: input.name, description: input.description ?? null, leadId: input.leadId ?? null }).returning();
          if (input.leadId) await tx.insert(teamMembers).values({ teamId: t!.id, membershipId: input.leadId });
          await audit(tx, { orgId: org.id, actorId: membership.id, action: 'team.created', entityType: 'team', entityId: t!.id, changes: { name: t!.name } });
          return t!;
        });
        return c.json({ team }, 201);
      } catch (e) {
        if (isUniqueViolation(e)) throw nameTaken();
        throw e;
      }
    })

    .patch('/:id', validate('json', updateTeamSchema), async (c) => {
      const { org, membership } = c.var.member;
      requireAdmin(membership);
      const input = c.req.valid('json');
      try {
        const team = await deps.db.transaction(async (tx) => {
          const before = await loadTeam(tx, org.id, c.req.param('id'));
          if (input.leadId) {
            await assertLead(tx, org.id, input.leadId);
            await tx.insert(teamMembers).values({ teamId: before.id, membershipId: input.leadId }).onConflictDoNothing();
          }
          const [t] = await tx.update(teams).set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description || null } : {}),
            ...(input.leadId !== undefined ? { leadId: input.leadId } : {}),
          }).where(eq(teams.id, before.id)).returning();
          await audit(tx, { orgId: org.id, actorId: membership.id, action: 'team.updated', entityType: 'team', entityId: before.id, changes: input });
          return t!;
        });
        return c.json({ team });
      } catch (e) {
        if (isUniqueViolation(e)) throw nameTaken();
        throw e;
      }
    })

    .delete('/:id', async (c) => {
      const { org, membership } = c.var.member;
      requireAdmin(membership);
      await deps.db.transaction(async (tx) => {
        const t = await loadTeam(tx, org.id, c.req.param('id'));
        await tx.delete(teams).where(eq(teams.id, t.id));
        await audit(tx, { orgId: org.id, actorId: membership.id, action: 'team.deleted', entityType: 'team', entityId: t.id, changes: { name: t.name } });
      });
      return c.json({ ok: true });
    })

    .post('/:id/members', validate('json', teamMemberSchema), async (c) => {
      const { org, membership } = c.var.member;
      const team = await loadTeam(deps.db, org.id, c.req.param('id'));
      if (!canManageMembers(membership, team)) throw forbidden('Only Admins and this team’s lead can change its members');
      const target = await loadTarget(deps.db, org.id, c.req.valid('json').membershipId);
      if (target.status !== 'active') throw badRequest('Only active members can join a team');
      // Team members fall under the lead's scope (FR-2.5), so a lead may add only people below them.
      if (!atLeast(membership.role, 'admin') && target.role !== 'member') throw forbidden('Team leads can add Members; ask an Admin to add Supervisors or Admins');
      await deps.db.insert(teamMembers).values({ teamId: team.id, membershipId: target.id }).onConflictDoNothing();
      return c.json({ ok: true }, 201);
    })

    .delete('/:id/members/:membershipId', async (c) => {
      const { org, membership } = c.var.member;
      const team = await loadTeam(deps.db, org.id, c.req.param('id'));
      if (!canManageMembers(membership, team)) throw forbidden('Only Admins and this team’s lead can change its members');
      const id = c.req.param('membershipId');
      if (team.leadId === id) throw badRequest('Choose a new lead before removing the current one');
      await deps.db.delete(teamMembers).where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.membershipId, id)));
      return c.json({ ok: true });
    });
