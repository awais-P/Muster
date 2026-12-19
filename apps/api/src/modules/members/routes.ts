import { and, asc, count, eq, inArray, ne, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { atLeast, ROLE_RANK, transferOwnershipSchema, updateMemberSchema, type Role } from '@muster/shared';
import type { AppEnv, Deps, MemberCtx } from '../../context';
import type { Tx } from '../../db/client';
import { memberships, teamMembers, teams, users } from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { inScope, scopeOf, wouldCreateCycle } from './scope';
import { stopForMember } from '../time/service';
import { endWorkdayFor } from '../attendance/service';
import { notify } from '../notifications/service';

type Target = { id: string; role: Role; status: string; userId: string };

/** FR-2.2 / FR-2.7: Owner manages everyone else; Admins manage Supervisors and Members, never the Owner or other Admins. */
export function canManage(actor: MemberCtx['membership'], target: Pick<Target, 'id' | 'role'>) {
  if (actor.id === target.id || target.role === 'owner') return false;
  if (actor.role === 'owner') return true;
  return actor.role === 'admin' && ROLE_RANK[target.role] < ROLE_RANK.admin;
}

async function loadTarget(tx: Tx | Deps['db'], orgId: string, id: string): Promise<Target> {
  const [t] = await tx.select({ id: memberships.id, role: memberships.role, status: memberships.status, userId: memberships.userId })
    .from(memberships).where(and(eq(memberships.id, id), eq(memberships.orgId, orgId))).limit(1);
  if (!t) throw notFound('Member not found');
  return t;
}

/** A supervisor who still has reports or leads teams cannot be demoted to Member. */
async function assertNoDependants(tx: Tx, orgId: string, id: string) {
  const [[reports], [led]] = await Promise.all([
    tx.select({ n: count() }).from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.reportsToId, id), ne(memberships.status, 'left'))), // suspended reports come back one day
    tx.select({ n: count() }).from(teams).where(and(eq(teams.orgId, orgId), eq(teams.leadId, id))),
  ]);
  const parts = [reports?.n ? `${reports.n} direct report${reports.n > 1 ? 's' : ''}` : '', led?.n ? `${led.n} team${led.n > 1 ? 's' : ''} they lead` : ''].filter(Boolean);
  if (parts.length) throw conflict(`Reassign their ${parts.join(' and ')} first.`);
}

/** /o/:slug/members — people, roles, reporting lines (Module 2). */
export const memberRoutes = (deps: Deps) => {
  async function setStatus(ctx: MemberCtx, id: string, status: 'active' | 'suspended' | 'left') {
    const { org, membership: actor } = ctx;
    if (!atLeast(actor.role, 'admin')) throw forbidden('Only Owners and Admins can suspend or remove members');
    const result = await deps.db.transaction(async (tx) => {
      const target = await loadTarget(tx, org.id, id);
      if (!canManage(actor, target)) throw forbidden(target.role === 'owner' ? 'The Owner cannot be suspended or removed' : 'Admins cannot change other Admins');
      if (target.status === status) return { ok: true };
      if (status !== 'active') {
        await stopForMember(tx, target.id, 'supervisor'); // a suspended person cannot keep a clock running
        await endWorkdayFor(tx, org.id, target.id); // … or stay clocked in, or sit in a room
      }
      if (status === 'left') {
        const [reports, led] = await Promise.all([
          tx.update(memberships).set({ reportsToId: null }).where(eq(memberships.reportsToId, target.id)).returning({ id: memberships.id }),
          tx.update(teams).set({ leadId: null }).where(eq(teams.leadId, target.id)).returning({ id: teams.id }),
        ]);
        await tx.delete(teamMembers).where(eq(teamMembers.membershipId, target.id));
        await tx.update(memberships).set({ status, reportsToId: null }).where(eq(memberships.id, target.id));
        await audit(tx, { orgId: org.id, actorId: actor.id, action: 'member.removed', entityType: 'member', entityId: target.id, changes: { unlinkedReports: reports.length, unledTeams: led.length } });
        return { ok: true, unlinkedReports: reports.map((r) => r.id), unledTeams: led.map((t) => t.id) };
      }
      await tx.update(memberships).set({ status }).where(eq(memberships.id, target.id));
      await audit(tx, { orgId: org.id, actorId: actor.id, action: status === 'active' ? 'member.restored' : 'member.suspended', entityType: 'member', entityId: target.id, changes: { from: target.status, to: status } });
      return { ok: true };
    });
    if (status !== 'active') {
      deps.hub.kick(id);
      deps.hub.touch(org.id, id);
      deps.hub.emit(`org:${org.id}`, 'rooms:changed');
    }
    return result;
  }

  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    // Everyone sees the people list and org chart (FR-2.6). `manageable` / `inScope` drive the UI's actions.
    .get('/', async (c) => {
      const { org, membership } = c.var.member;
      const [rows, links, scope] = await Promise.all([
        deps.db.select({
          id: memberships.id, userId: users.id, fullName: users.fullName, email: users.email, avatarUrl: users.avatarUrl,
          role: memberships.role, status: memberships.status, jobTitle: memberships.jobTitle,
          reportsToId: memberships.reportsToId, joinedAt: memberships.joinedAt,
        }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(memberships.orgId, org.id)).orderBy(asc(users.fullName)).limit(1000),
        deps.db.select({ teamId: teamMembers.teamId, membershipId: teamMembers.membershipId })
          .from(teamMembers).innerJoin(teams, eq(teams.id, teamMembers.teamId)).where(eq(teams.orgId, org.id)),
        scopeOf(deps.db, org.id, membership),
      ]);
      const teamsOf = new Map<string, string[]>();
      for (const l of links) teamsOf.set(l.membershipId, [...(teamsOf.get(l.membershipId) ?? []), l.teamId]);
      rows.sort((a, b) => ROLE_RANK[b.role] - ROLE_RANK[a.role]);
      return c.json({
        members: rows.map((m) => ({
          ...m,
          teamIds: teamsOf.get(m.id) ?? [],
          inScope: m.id !== membership.id && inScope(scope, m.id),
          manageable: canManage(membership, m),
        })),
      });
    })

    .patch('/:id', validate('json', updateMemberSchema), async (c) => {
      const { org, membership: actor } = c.var.member;
      const input = c.req.valid('json');
      if (!atLeast(actor.role, 'admin')) throw forbidden('Only Owners and Admins can change roles and reporting lines');
      const updated = await deps.db.transaction(async (tx) => {
        const target = await loadTarget(tx, org.id, c.req.param('id'));
        if (!canManage(actor, target)) throw forbidden(target.role === 'owner' ? 'The Owner cannot be changed here' : 'Admins cannot change other Admins');
        const changes: Record<string, unknown> = {};

        if (input.role && input.role !== target.role) {
          if (ROLE_RANK[input.role] > ROLE_RANK[actor.role]) throw forbidden('You cannot grant a role higher than your own'); // BR-14
          if (input.role === 'member') await assertNoDependants(tx, org.id, target.id);
          changes.role = { from: target.role, to: input.role };
        }
        if (input.reportsToId !== undefined) {
          // One reporting-line change per org at a time, so two crossing edits cannot form a loop.
          if (input.reportsToId) await tx.execute(sql`SELECT 1 FROM organizations WHERE id = ${org.id} FOR UPDATE`);
          if (input.reportsToId) {
            const manager = await loadTarget(tx, org.id, input.reportsToId);
            if (manager.status !== 'active') throw badRequest('The manager must be an active member', { reportsToId: 'Inactive member' });
            if (!atLeast(manager.role, 'supervisor')) throw badRequest('The manager must be a Supervisor or above', { reportsToId: 'Not a supervisor' });
            if (await wouldCreateCycle(tx, target.id, manager.id)) throw badRequest('That would create a reporting loop', { reportsToId: 'Creates a loop' });
          }
          changes.reportsToId = input.reportsToId;
        }
        if (input.jobTitle !== undefined) changes.jobTitle = input.jobTitle || null;

        const [row] = await tx.update(memberships).set({
          ...(input.role ? { role: input.role } : {}),
          ...(input.reportsToId !== undefined ? { reportsToId: input.reportsToId } : {}),
          ...(input.jobTitle !== undefined ? { jobTitle: input.jobTitle || null } : {}),
        }).where(eq(memberships.id, target.id)).returning({ id: memberships.id, role: memberships.role, reportsToId: memberships.reportsToId, jobTitle: memberships.jobTitle });
        if (Object.keys(changes).length) {
          await audit(tx, { orgId: org.id, actorId: actor.id, action: 'member.updated', entityType: 'member', entityId: target.id, changes });
        }
        if (changes.role) await notify(tx, deps.hub, { orgId: org.id, to: [target.id], type: 'role_changed', entityType: 'member', entityId: target.id, actorId: actor.id, payload: changes.role as Record<string, unknown> });
        return row!;
      });
      // A new role changes what the live connection may watch: make it reconnect and re-check.
      if (input.role) deps.hub.kick(updated.id);
      return c.json({ member: updated });
    })

    // FR-2.7: suspend keeps everything; remove also clears their links so nobody reports to a departed person.
    .post('/:id/suspend', async (c) => c.json(await setStatus(c.var.member, c.req.param('id'), 'suspended')))
    .post('/:id/restore', async (c) => c.json(await setStatus(c.var.member, c.req.param('id'), 'active')))
    .delete('/:id', async (c) => c.json(await setStatus(c.var.member, c.req.param('id'), 'left')))

    // FR-2.1: only the Owner can hand ownership to an Admin; the old Owner becomes an Admin.
    .post('/transfer-ownership', validate('json', transferOwnershipSchema), async (c) => {
      const { org, membership: actor } = c.var.member;
      if (actor.role !== 'owner') throw forbidden('Only the Owner can transfer ownership');
      await deps.db.transaction(async (tx) => {
        const target = await loadTarget(tx, org.id, c.req.valid('json').membershipId);
        if (target.role !== 'admin' || target.status !== 'active') throw badRequest('Ownership can only go to an active Admin');
        await tx.update(memberships).set({ role: 'admin' }).where(eq(memberships.id, actor.id)); // free the one-owner slot first
        await tx.update(memberships).set({ role: 'owner' }).where(eq(memberships.id, target.id));
        await audit(tx, { orgId: org.id, actorId: actor.id, action: 'org.ownership_transferred', entityType: 'member', entityId: target.id, changes: { from: actor.id, to: target.id } });
      });
      return c.json({ ok: true });
    });
};

/** Active members of this org among `ids` (used by the teams module). */
export const activeMembersIn = (db: Deps['db'] | Tx, orgId: string, ids: string[]) =>
  ids.length ? db.select({ id: memberships.id, role: memberships.role }).from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.status, 'active'), inArray(memberships.id, ids))) : Promise.resolve([]);

export { loadTarget };
