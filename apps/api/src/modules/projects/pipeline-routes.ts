import { and, asc, count, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { atLeast, createPipelineSchema, saveStagesSchema, updatePipelineSchema } from '@muster/shared';
import type { AppEnv, Deps, MemberCtx } from '../../context';
import type { Tx } from '../../db/client';
import { memberships, pipelines, pipelineStages, projects, taskAssignments, tasks } from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { ensurePipelines, stagesOf } from './pipelines';

type Membership = MemberCtx['membership'];
/** FR-4.1: Admins edit every pipeline; a Supervisor edits pipelines they created. Templates belong to Admins. */
const canEdit = (m: Membership, p: { createdBy: string | null }) => atLeast(m.role, 'admin') || (m.role === 'supervisor' && p.createdBy === m.id);

async function loadPipeline(db: Deps['db'] | Tx, orgId: string, id: string) {
  const [p] = await db.select().from(pipelines).where(and(eq(pipelines.id, id), eq(pipelines.orgId, orgId))).limit(1);
  if (!p) throw notFound('Pipeline not found');
  return p;
}

/** /o/:slug/pipelines — list, create (as a copy), rename, make default, archive, edit stages (FR-4.1, 4.2, 4.9). */
export const pipelineRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    .get('/', async (c) => {
      const { org, membership } = c.var.member;
      await ensurePipelines(deps.db, org.id);
      const [list, usage] = await Promise.all([
        deps.db.select({ id: pipelines.id, name: pipelines.name, description: pipelines.description, isDefault: pipelines.isDefault, createdBy: pipelines.createdBy })
          .from(pipelines).where(and(eq(pipelines.orgId, org.id), eq(pipelines.isArchived, false))).orderBy(asc(pipelines.name)),
        deps.db.select({ pipelineId: projects.pipelineId, n: count() }).from(projects).where(eq(projects.orgId, org.id)).groupBy(projects.pipelineId),
      ]);
      const stages = await stagesOf(deps.db, list.map((p) => p.id));
      const used = new Map(usage.map((u) => [u.pipelineId, u.n]));
      return c.json({
        pipelines: list.map((p) => ({ ...p, stages: stages.filter((s) => s.pipelineId === p.id), projectCount: used.get(p.id) ?? 0, editable: canEdit(membership, p) })),
      });
    })

    .post('/', validate('json', createPipelineSchema), async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'supervisor')) throw forbidden('Only Supervisors and above can create pipelines');
      const input = c.req.valid('json');
      const pipeline = await deps.db.transaction(async (tx) => {
        await ensurePipelines(tx, org.id);
        const [source] = await tx.select({ id: pipelines.id }).from(pipelines)
          .where(and(eq(pipelines.orgId, org.id), input.copyFromId ? eq(pipelines.id, input.copyFromId) : eq(pipelines.isDefault, true))).limit(1);
        if (!source) throw badRequest('Pipeline to copy not found');
        const [p] = await tx.insert(pipelines).values({ orgId: org.id, name: input.name, description: input.description ?? null, createdBy: membership.id }).returning();
        const src = await tx.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, source.id)).orderBy(asc(pipelineStages.position));
        const copies = await tx.insert(pipelineStages).values(src.map(({ id: _id, pipelineId: _p, sendBackToId: _s, ...rest }) => ({ ...rest, pipelineId: p!.id })))
          .returning({ id: pipelineStages.id, position: pipelineStages.position });
        const newByPos = new Map(copies.map((s) => [s.position, s.id]));
        const oldPos = new Map(src.map((s) => [s.id, s.position]));
        for (const s of src) {
          if (s.sendBackToId) await tx.update(pipelineStages).set({ sendBackToId: newByPos.get(oldPos.get(s.sendBackToId)!)! }).where(eq(pipelineStages.id, newByPos.get(s.position)!));
        }
        await audit(tx, { orgId: org.id, actorId: membership.id, action: 'pipeline.created', entityType: 'project', entityId: p!.id, changes: { name: p!.name } });
        return p!;
      });
      return c.json({ pipeline }, 201);
    })

    .patch('/:id', validate('json', updatePipelineSchema), async (c) => {
      const { org, membership } = c.var.member;
      const input = c.req.valid('json');
      const updated = await deps.db.transaction(async (tx) => {
        const p = await loadPipeline(tx, org.id, c.req.param('id'));
        if (!canEdit(membership, p)) throw forbidden('You can only change pipelines you created');
        if (input.isDefault && !atLeast(membership.role, 'admin')) throw forbidden('Only Admins choose the default pipeline');
        if (input.isDefault && p.isArchived) throw badRequest('Restore this pipeline before making it the default');
        if (input.isDefault) await tx.update(pipelines).set({ isDefault: false }).where(and(eq(pipelines.orgId, org.id), eq(pipelines.isDefault, true)));
        const [row] = await tx.update(pipelines).set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description || null } : {}),
          ...(input.isDefault ? { isDefault: true } : {}),
        }).where(eq(pipelines.id, p.id)).returning();
        return row!;
      });
      return c.json({ pipeline: updated });
    })

    // Archived pipelines keep working for existing projects; they just cannot be chosen for new ones.
    .delete('/:id', async (c) => {
      const { org, membership } = c.var.member;
      const p = await loadPipeline(deps.db, org.id, c.req.param('id'));
      if (!canEdit(membership, p)) throw forbidden('You can only archive pipelines you created');
      if (p.isDefault) throw badRequest('Choose another default pipeline before archiving this one');
      await deps.db.update(pipelines).set({ isArchived: true }).where(eq(pipelines.id, p.id));
      return c.json({ ok: true });
    })

    /**
     * Saves the full, ordered stage list. Existing stages (with id) are updated in place so tasks keep
     * their stage; new ones are inserted; a stage can be removed only when no task is currently in it.
     */
    .put('/:id/stages', validate('json', saveStagesSchema), async (c) => {
      const { org, membership } = c.var.member;
      const { stages } = c.req.valid('json');
      await deps.db.transaction(async (tx) => {
        const p = await loadPipeline(tx, org.id, c.req.param('id'));
        if (!canEdit(membership, p)) throw forbidden('You can only change pipelines you created');
        const existing = await tx.select({ id: pipelineStages.id, name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.pipelineId, p.id));
        const keep = stages.map((s) => s.id).filter((id): id is string => !!id);
        if (keep.some((id) => !existing.some((e) => e.id === id))) throw badRequest('A stage does not belong to this pipeline');

        const removed = existing.filter((e) => !keep.includes(e.id));
        if (removed.length) {
          const busy = await tx.select({ stageId: tasks.currentStageId, n: count() }).from(tasks)
            .where(inArray(tasks.currentStageId, removed.map((r) => r.id))).groupBy(tasks.currentStageId);
          if (busy.length) {
            const name = removed.find((r) => r.id === busy[0]!.stageId)!.name;
            throw conflict(`Move the ${busy[0]!.n} task(s) out of “${name}” before removing it`);
          }
          // Removing a stage would delete who worked it and their tracked time (assignments cascade): refuse once used.
          const [used] = await tx.select({ stageId: taskAssignments.stageId }).from(taskAssignments).where(inArray(taskAssignments.stageId, removed.map((r) => r.id))).limit(1);
          if (used) {
            const name = removed.find((r) => r.id === used.stageId)!.name;
            throw conflict(`“${name}” has work history on tasks. Copy the pipeline without it for new projects instead.`);
          }
        }

        const assignees = stages.map((s) => s.defaultAssigneeId).filter((id): id is string => !!id);
        if (assignees.length) {
          const ok = await tx.select({ id: memberships.id }).from(memberships)
            .where(and(eq(memberships.orgId, org.id), eq(memberships.status, 'active'), inArray(memberships.id, assignees)));
          if (new Set(ok.map((r) => r.id)).size !== new Set(assignees).size) throw badRequest('Default assignees must be active members');
        }

        // Positions are unique per pipeline: park the kept rows on temporary negative positions first.
        if (keep.length) await tx.update(pipelineStages).set({ position: sql`-${pipelineStages.position} - 1000` }).where(inArray(pipelineStages.id, keep));
        if (removed.length) await tx.delete(pipelineStages).where(and(eq(pipelineStages.pipelineId, p.id), notInArray(pipelineStages.id, keep.length ? keep : ['00000000-0000-0000-0000-000000000000'])));

        const ids: string[] = [];
        for (const [i, s] of stages.entries()) {
          const values = {
            name: s.name, kind: s.kind, position: i + 1, requiredPasses: s.kind === 'done' ? 1 : s.requiredPasses,
            canSendBack: s.sendBackToIndex !== null, defaultAssigneeId: s.kind === 'done' ? null : s.defaultAssigneeId,
            separateDuties: s.separateDuties, blockOnOpenBugs: s.blockOnOpenBugs, skipWhenNoBugs: s.skipWhenNoBugs, color: s.color, sendBackToId: null,
          };
          if (s.id) { await tx.update(pipelineStages).set(values).where(eq(pipelineStages.id, s.id)); ids.push(s.id); }
          else { const [row] = await tx.insert(pipelineStages).values({ ...values, pipelineId: p.id }).returning({ id: pipelineStages.id }); ids.push(row!.id); }
        }
        for (const [i, s] of stages.entries()) {
          if (s.sendBackToIndex !== null) await tx.update(pipelineStages).set({ sendBackToId: ids[s.sendBackToIndex]! }).where(eq(pipelineStages.id, ids[i]!));
        }
        await audit(tx, { orgId: org.id, actorId: membership.id, action: 'pipeline.stages_saved', entityType: 'project', entityId: p.id, changes: { stages: stages.map((s) => s.name), removed: removed.map((r) => r.name) } });
      });
      const [saved] = await Promise.all([stagesOf(deps.db, [c.req.param('id')])]);
      return c.json({ stages: saved });
    });
