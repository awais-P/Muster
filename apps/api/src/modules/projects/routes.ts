import { and, asc, count, eq, max, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { atLeast, createProjectSchema, createSectionSchema, updateProjectSchema, updateSectionSchema } from '@muster/shared';
import type { AppEnv, Deps, MemberCtx } from '../../context';
import type { DB, Tx } from '../../db/client';
import { pipelines, projects, sections, tasks, teams } from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { ensurePipelines, stagesOf } from './pipelines';

const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === '23505' || err?.cause?.code === '23505';
};

export async function loadProject(db: DB | Tx, orgId: string, key: string) {
  const [p] = await db.select().from(projects).where(and(eq(projects.orgId, orgId), eq(projects.key, key.toUpperCase()))).limit(1);
  if (!p) throw notFound('Project not found');
  return p;
}

/**
 * Who may change a project and its tasks: Owners/Admins always; a Supervisor when the project
 * has no team, belongs to a team they lead, or they created it. Members never (FR-3.1, FR-3.3).
 */
export function canManageWith(m: MemberCtx['membership'], p: { teamId: string | null; createdBy: string | null }, leadOf: (teamId: string) => string | null | undefined) {
  if (atLeast(m.role, 'admin')) return true;
  if (m.role !== 'supervisor') return false;
  return !p.teamId || p.createdBy === m.id || leadOf(p.teamId) === m.id;
}
export async function canManageProject(db: DB | Tx, m: MemberCtx['membership'], p: { teamId: string | null; createdBy: string | null }) {
  if (m.role !== 'supervisor' || !p.teamId) return canManageWith(m, p, () => null);
  const [t] = await db.select({ leadId: teams.leadId }).from(teams).where(eq(teams.id, p.teamId)).limit(1);
  return canManageWith(m, p, () => t?.leadId);
}
export async function assertCanManage(db: DB | Tx, m: MemberCtx['membership'], p: { teamId: string | null; createdBy: string | null }) {
  if (!(await canManageProject(db, m, p))) throw forbidden('Only Admins and this project’s supervisors can change it');
}

/** /o/:slug/projects — projects and their sections (FR-3.1, FR-3.2). */
export const projectRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    .get('/', async (c) => {
      const { org, membership } = c.var.member;
      const rows = await deps.db.select({
        id: projects.id, key: projects.key, name: projects.name, description: projects.description, status: projects.status,
        teamId: projects.teamId, pipelineId: projects.pipelineId, createdBy: projects.createdBy, createdAt: projects.createdAt,
        taskCount: count(tasks.id),
        openCount: sql<number>`count(${tasks.id}) FILTER (WHERE ${tasks.status} NOT IN ('done','cancelled'))`.mapWith(Number),
      }).from(projects).leftJoin(tasks, eq(tasks.projectId, projects.id))
        .where(eq(projects.orgId, org.id)).groupBy(projects.id).orderBy(asc(projects.name));
      // One query for all team leads instead of one per project.
      const leads = new Map((await deps.db.select({ id: teams.id, leadId: teams.leadId }).from(teams).where(eq(teams.orgId, org.id))).map((t) => [t.id, t.leadId]));
      return c.json({ projects: rows.map((p) => ({ ...p, manageable: canManageWith(membership, p, (id) => leads.get(id)) })) });
    })

    .post('/', validate('json', createProjectSchema), async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'supervisor')) throw forbidden('Only Supervisors and above can create projects');
      const input = c.req.valid('json');
      try {
        const project = await deps.db.transaction(async (tx) => {
          await ensurePipelines(tx, org.id);
          const [pipeline] = await tx.select({ id: pipelines.id }).from(pipelines)
            .where(and(eq(pipelines.orgId, org.id), eq(pipelines.isArchived, false), input.pipelineId ? eq(pipelines.id, input.pipelineId) : eq(pipelines.isDefault, true))).limit(1);
          if (!pipeline) throw badRequest('Choose a pipeline', { pipelineId: 'Not found' });
          if (input.teamId) {
            const [team] = await tx.select({ leadId: teams.leadId }).from(teams).where(and(eq(teams.id, input.teamId), eq(teams.orgId, org.id))).limit(1);
            if (!team) throw badRequest('Team not found', { teamId: 'Not found' });
            if (membership.role === 'supervisor' && team.leadId !== membership.id) throw forbidden('Supervisors can create projects only for teams they lead');
          }
          const [p] = await tx.insert(projects).values({
            orgId: org.id, key: input.key, name: input.name, description: input.description ?? null,
            teamId: input.teamId ?? null, pipelineId: pipeline.id, createdBy: membership.id,
          }).returning();
          await audit(tx, { orgId: org.id, actorId: membership.id, action: 'project.created', entityType: 'project', entityId: p!.id, changes: { key: p!.key, name: p!.name } });
          return p!;
        });
        return c.json({ project }, 201);
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('That key is already used by another project', { key: 'Already used' });
        throw e;
      }
    })

    // One request for the whole project screen: project, its stages and its sections.
    .get('/:key', async (c) => {
      const { org, membership } = c.var.member;
      const p = await loadProject(deps.db, org.id, c.req.param('key'));
      const [stages, secs, manageable] = await Promise.all([
        stagesOf(deps.db, [p.pipelineId]),
        deps.db.select({ id: sections.id, name: sections.name, position: sections.position }).from(sections)
          .where(eq(sections.projectId, p.id)).orderBy(asc(sections.position)),
        canManageProject(deps.db, membership, p),
      ]);
      return c.json({ project: { ...p, manageable }, stages, sections: secs });
    })

    .patch('/:key', validate('json', updateProjectSchema), async (c) => {
      const { org, membership } = c.var.member;
      const p = await loadProject(deps.db, org.id, c.req.param('key'));
      await assertCanManage(deps.db, membership, p);
      const input = c.req.valid('json');
      if (input.teamId !== undefined && input.teamId !== p.teamId) {
        if (input.teamId) {
          const [team] = await deps.db.select({ leadId: teams.leadId }).from(teams).where(and(eq(teams.id, input.teamId), eq(teams.orgId, org.id))).limit(1);
          if (!team) throw badRequest('Team not found', { teamId: 'Not found' });
          if (membership.role === 'supervisor' && team.leadId !== membership.id) throw forbidden('Supervisors can move projects only to teams they lead');
        } else if (membership.role === 'supervisor') {
          throw forbidden('Only Admins can take a project out of its team');
        }
      }
      const [updated] = await deps.db.update(projects).set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description || null } : {}),
        ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.stuckAfterDays !== undefined ? { stuckAfterDays: input.stuckAfterDays } : {}),
      }).where(eq(projects.id, p.id)).returning();
      if (input.teamId !== undefined && input.teamId !== p.teamId) {
        await audit(deps.db, { orgId: org.id, actorId: membership.id, action: 'project.team_changed', entityType: 'project', entityId: p.id, changes: { from: p.teamId, to: input.teamId } });
      }
      return c.json({ project: updated! });
    })

    .post('/:key/sections', validate('json', createSectionSchema), async (c) => {
      const { org, membership } = c.var.member;
      const p = await loadProject(deps.db, org.id, c.req.param('key'));
      await assertCanManage(deps.db, membership, p);
      try {
        const [[last]] = await Promise.all([deps.db.select({ n: max(sections.position) }).from(sections).where(eq(sections.projectId, p.id))]);
        const [s] = await deps.db.insert(sections).values({ projectId: p.id, name: c.req.valid('json').name, position: (last?.n ?? 0) + 1 })
          .returning({ id: sections.id, name: sections.name, position: sections.position });
        return c.json({ section: s! }, 201);
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('A section with this name already exists', { name: 'Already used' });
        throw e;
      }
    })

    .patch('/:key/sections/:id', validate('json', updateSectionSchema), async (c) => {
      const { org, membership } = c.var.member;
      const p = await loadProject(deps.db, org.id, c.req.param('key'));
      await assertCanManage(deps.db, membership, p);
      const input = c.req.valid('json');
      try {
        const [s] = await deps.db.update(sections).set(input).where(and(eq(sections.id, c.req.param('id')), eq(sections.projectId, p.id)))
          .returning({ id: sections.id, name: sections.name, position: sections.position });
        if (!s) throw notFound('Section not found');
        return c.json({ section: s });
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('A section with this name already exists', { name: 'Already used' });
        throw e;
      }
    })

    // Deleting a section keeps its tasks; they move to "No section" (FR-3.2).
    .delete('/:key/sections/:id', async (c) => {
      const { org, membership } = c.var.member;
      const p = await loadProject(deps.db, org.id, c.req.param('key'));
      await assertCanManage(deps.db, membership, p);
      const [s] = await deps.db.delete(sections).where(and(eq(sections.id, c.req.param('id')), eq(sections.projectId, p.id))).returning({ id: sections.id });
      if (!s) throw notFound('Section not found');
      return c.json({ ok: true });
    });
