import { and, asc, desc, eq, exists, inArray, isNull, notInArray, sql, type SQL } from 'drizzle-orm';
import { Hono } from 'hono';
import { atLeast, commentSchema, createTaskSchema, reasonSchema, reopenSchema, sendBackSchema, setAssigneesSchema, taskFilterSchema, updateTaskSchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { bugReports, memberships, pipelineStages, projects, sections, taskAssignments, taskComments, tasks, taskTransitions, users } from '../../db/schema';
import { audit } from '../../lib/audit';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { inScope, scopeOf } from '../members/scope';
import { stagesOf } from '../projects/pipelines';
import { cancelTask, loadForTransition, passStage, reopenTask, sendBack, skipStage } from './engine';
import { assertCanManage, canManageProject, loadProject } from '../projects/routes';
import { stopForAssignments } from '../time/service';
import { mentionedIn, notify, notifyAssigned, notifyTurn, taskPayload } from '../notifications/service';

const taskColumns = {
  id: tasks.id, number: tasks.number, externalRef: tasks.externalRef, title: tasks.title, priority: tasks.priority, status: tasks.status,
  sectionId: tasks.sectionId, currentStageId: tasks.currentStageId, dueAt: tasks.dueAt, estimateMinutes: tasks.estimateMinutes,
  trackedSeconds: tasks.trackedSeconds, sendBackCount: tasks.sendBackCount, version: tasks.version, updatedAt: tasks.updatedAt,
  // FR-6.7 open-bug count on every row; one indexed count per row (bug_reports_task_status_idx).
  openBugs: sql<number>`(SELECT count(*)::int FROM bug_reports b WHERE b.task_id = "tasks"."id" AND b.status IN ('open', 'in_progress', 'fixed', 'reopened'))`,
};

/** Search-as-you-type: "ERP-42" / "42" match the number, otherwise prefix words over title + client reference (GIN index). */
function searchCondition(q: string): SQL | undefined {
  const num = /^(?:[a-z][a-z0-9]{1,9}-)?(\d{1,9})$/i.exec(q);
  const words = q.toLowerCase().split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).slice(0, 6);
  const text = words.length ? sql`${tasks.search} @@ to_tsquery('simple', ${words.map((w) => `${w}:*`).join(' & ')})` : undefined;
  const ref = sql`${tasks.externalRef} ILIKE ${q.replace(/[%_\\]/g, '') + '%'}`;
  if (num) return sql`(${tasks.number} = ${Number(num[1])} OR ${ref}${text ? sql` OR ${text}` : sql``})`;
  return text ? sql`(${text} OR ${ref})` : ref;
}

const priorityRank = sql`CASE ${tasks.priority} WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;

/** /o/:slug/projects/:key/tasks — list (sheet / board views) and create (FR-3.3, 3.5–3.7). */
export const projectTaskRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    .get('/', validate('query', taskFilterSchema), async (c) => {
      const { org } = c.var.member;
      const p = await loadProject(deps.db, org.id, c.req.param('key')!);
      const f = c.req.valid('query');
      const conds: (SQL | undefined)[] = [eq(tasks.projectId, p.id)];
      if (f.q) conds.push(searchCondition(f.q));
      if (f.stageId) conds.push(eq(tasks.currentStageId, f.stageId));
      if (f.sectionId) conds.push(eq(tasks.sectionId, f.sectionId));
      if (f.priority) conds.push(eq(tasks.priority, f.priority));
      if (f.status) conds.push(eq(tasks.status, f.status));
      if (f.assigneeId) {
        conds.push(exists(deps.db.select({ one: sql`1` }).from(taskAssignments)
          .where(and(eq(taskAssignments.taskId, tasks.id), eq(taskAssignments.assigneeId, f.assigneeId)))));
      }
      // Two queries, no N+1: the tasks, then every assignment of this project in one go.
      const [rows, assignments] = await Promise.all([
        deps.db.select(taskColumns).from(tasks).where(and(...conds)).orderBy(asc(tasks.number)).limit(2000),
        deps.db.select({ taskId: taskAssignments.taskId, stageId: taskAssignments.stageId, assigneeId: taskAssignments.assigneeId, round: taskAssignments.round, status: taskAssignments.status })
          .from(taskAssignments).innerJoin(tasks, eq(tasks.id, taskAssignments.taskId)).where(eq(tasks.projectId, p.id)),
      ]);
      const ids = new Set(rows.map((r) => r.id));
      return c.json({ tasks: rows, assignments: assignments.filter((a) => ids.has(a.taskId)) });
    })

    .post('/', validate('json', createTaskSchema), async (c) => {
      const { org, membership } = c.var.member;
      const input = c.req.valid('json');
      const task = await deps.db.transaction(async (tx) => {
        const p = await loadProject(tx, org.id, c.req.param('key')!);
        await assertCanManage(tx, membership, p);
        if (p.status === 'archived') throw badRequest('This project is archived');
        if (input.sectionId) {
          const [s] = await tx.select({ id: sections.id }).from(sections).where(and(eq(sections.id, input.sectionId), eq(sections.projectId, p.id))).limit(1);
          if (!s) throw badRequest('Section not found', { sectionId: 'Not in this project' });
        }
        const [first] = await tx.select({ id: pipelineStages.id, defaultAssigneeId: pipelineStages.defaultAssigneeId })
          .from(pipelineStages).where(eq(pipelineStages.pipelineId, p.pipelineId)).orderBy(asc(pipelineStages.position)).limit(1);
        if (!first) throw badRequest('This project’s pipeline has no stages');
        // Atomic per-project numbering: concurrent creates can never get the same ERP-n.
        const [num] = await tx.update(projects).set({ nextNumber: sql`${projects.nextNumber} + 1` }).where(eq(projects.id, p.id))
          .returning({ n: sql<number>`${projects.nextNumber} - 1` });
        const [t] = await tx.insert(tasks).values({
          orgId: org.id, projectId: p.id, number: Number(num!.n), title: input.title, description: input.description ?? null,
          externalRef: input.externalRef || null, sectionId: input.sectionId ?? null, priority: input.priority ?? 'medium',
          dueAt: input.dueAt ? new Date(input.dueAt) : null, estimateMinutes: input.estimateMinutes ?? null,
          currentStageId: first.id, createdBy: membership.id,
        }).returning(taskColumns);
        if (first.defaultAssigneeId) {
          await tx.insert(taskAssignments).values({ taskId: t!.id, stageId: first.id, assigneeId: first.defaultAssigneeId, assignedBy: membership.id });
          await notifyAssigned(tx, deps.hub, t!.id, first.id, [first.defaultAssigneeId], membership.id);
        }
        await audit(tx, { orgId: org.id, actorId: membership.id, action: 'task.created', entityType: 'task', entityId: t!.id, changes: { key: `${p.key}-${t!.number}` } });
        return t!;
      });
      return c.json({ task }, 201);
    });

/** /o/:slug/tasks/:id — detail, edit, per-stage assignment, comments (FR-3.4, 3.8, 3.9). */
export const taskRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    .get('/:id', async (c) => {
      const { org, membership } = c.var.member;
      const [row] = await deps.db.select({ task: tasks, project: { key: projects.key, name: projects.name, pipelineId: projects.pipelineId, teamId: projects.teamId, createdBy: projects.createdBy } })
        .from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(and(eq(tasks.id, c.req.param('id')), eq(tasks.orgId, org.id))).limit(1);
      if (!row) throw notFound('Task not found');
      const { search: _search, ...task } = row.task;
      const [stages, assignments, comments, manageable, transitions, bugs] = await Promise.all([
        stagesOf(deps.db, [row.project.pipelineId]),
        deps.db.select({ id: taskAssignments.id, stageId: taskAssignments.stageId, assigneeId: taskAssignments.assigneeId, round: taskAssignments.round, status: taskAssignments.status, trackedSeconds: taskAssignments.trackedSeconds })
          .from(taskAssignments).where(eq(taskAssignments.taskId, task.id)).orderBy(asc(taskAssignments.round)),
        deps.db.select({ id: taskComments.id, body: taskComments.body, createdAt: taskComments.createdAt, editedAt: taskComments.editedAt, authorId: taskComments.authorId, authorName: users.fullName })
          .from(taskComments).leftJoin(memberships, eq(memberships.id, taskComments.authorId)).leftJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(taskComments.taskId, task.id), isNull(taskComments.deletedAt))).orderBy(asc(taskComments.createdAt)).limit(500),
        canManageProject(deps.db, membership, row.project),
        deps.db.select({ id: taskTransitions.id, kind: taskTransitions.kind, fromStageId: taskTransitions.fromStageId, toStageId: taskTransitions.toStageId,
          reason: taskTransitions.reason, createdAt: taskTransitions.createdAt, actorName: users.fullName })
          .from(taskTransitions).leftJoin(memberships, eq(memberships.id, taskTransitions.actorId)).leftJoin(users, eq(users.id, memberships.userId))
          .where(eq(taskTransitions.taskId, task.id)).orderBy(asc(taskTransitions.createdAt), asc(taskTransitions.id)).limit(300), // UUIDv7 ids break ties within one transaction
        deps.db.select({ id: bugReports.id, number: bugReports.number, title: bugReports.title, severity: bugReports.severity, status: bugReports.status,
          assignedTo: bugReports.assignedTo, raisedBy: bugReports.raisedBy, reopenCount: bugReports.reopenCount, createdAt: bugReports.createdAt })
          .from(bugReports).where(eq(bugReports.taskId, task.id)).orderBy(asc(bugReports.number)).limit(200),
      ]);
      // Per-person time is visible to that person and to the project's managers only; the task total stays public.
      const visible = manageable ? assignments : assignments.map((a) => (a.assigneeId === membership.id ? a : { ...a, trackedSeconds: null }));
      // FR-6.7: the bug list is for people on the task (and managers); everyone else sees the open count on the row only.
      const onTask = manageable || assignments.some((a) => a.assigneeId === membership.id);
      const myKinds = new Set(assignments.filter((a) => a.assigneeId === membership.id).map((a) => stages.find((s) => s.id === a.stageId)?.kind));
      const canRaiseBug = (manageable || myKinds.has('qa') || myKinds.has('review') || myKinds.has('approval')) && task.status !== 'done' && task.status !== 'cancelled';
      return c.json({ task, project: { key: row.project.key, name: row.project.name }, stages, assignments: visible, comments, manageable, transitions,
        bugs: onTask ? bugs : bugs.filter((b) => b.raisedBy === membership.id || b.assignedTo === membership.id), canRaiseBug });
    })

    .patch('/:id', validate('json', updateTaskSchema), async (c) => {
      const { org, membership } = c.var.member;
      const { version, ...input } = c.req.valid('json');
      const updated = await deps.db.transaction(async (tx) => {
        const [cur] = await tx.select({ id: tasks.id, projectId: tasks.projectId }).from(tasks).where(and(eq(tasks.id, c.req.param('id')), eq(tasks.orgId, org.id))).limit(1);
        if (!cur) throw notFound('Task not found');
        const [p] = await tx.select().from(projects).where(eq(projects.id, cur.projectId)).limit(1);
        await assertCanManage(tx, membership, p!);
        if (input.sectionId) {
          const [s] = await tx.select({ id: sections.id }).from(sections).where(and(eq(sections.id, input.sectionId), eq(sections.projectId, cur.projectId))).limit(1);
          if (!s) throw badRequest('Section not found', { sectionId: 'Not in this project' });
        }
        const [t] = await tx.update(tasks).set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description || null } : {}),
          ...(input.externalRef !== undefined ? { externalRef: input.externalRef || null } : {}),
          ...(input.sectionId !== undefined ? { sectionId: input.sectionId } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.dueAt !== undefined ? { dueAt: input.dueAt ? new Date(input.dueAt) : null } : {}),
          ...(input.estimateMinutes !== undefined ? { estimateMinutes: input.estimateMinutes } : {}),
          version: sql`${tasks.version} + 1`, updatedAt: new Date(),
        }).where(and(eq(tasks.id, cur.id), eq(tasks.version, version))).returning(taskColumns);
        if (!t) throw conflict('Someone else changed this task. Reload to see their changes.');
        return t;
      });
      return c.json({ task: updated });
    })

    // Replace who is assigned to one stage of a task (current round). BR-1: Supervisors assign within their scope.
    .put('/:id/stages/:stageId/assignees', validate('json', setAssigneesSchema), async (c) => {
      const { org, membership } = c.var.member;
      const { overrideReason } = c.req.valid('json');
      const wanted = [...new Set(c.req.valid('json').assigneeIds)];
      const result = await deps.db.transaction(async (tx) => {
        const [t] = await tx.select({ id: tasks.id, projectId: tasks.projectId, pipelineId: projects.pipelineId, teamId: projects.teamId, createdBy: projects.createdBy })
          .from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(and(eq(tasks.id, c.req.param('id')), eq(tasks.orgId, org.id))).limit(1);
        if (!t) throw notFound('Task not found');
        await assertCanManage(tx, membership, t);
        // Serialize with passes and send-backs (they lock the task row too), so a row passed meanwhile is never deleted.
        await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, t.id)).for('update');
        const stageId = c.req.param('stageId');
        const [stage] = await tx.select({ id: pipelineStages.id, kind: pipelineStages.kind, position: pipelineStages.position, separateDuties: pipelineStages.separateDuties }).from(pipelineStages)
          .where(and(eq(pipelineStages.id, stageId), eq(pipelineStages.pipelineId, t.pipelineId))).limit(1);
        if (!stage) throw notFound('Stage not found');
        if (stage.kind === 'done' && wanted.length) throw badRequest('Nobody is assigned to the done stage');

        if (wanted.length) {
          const valid = await tx.select({ id: memberships.id }).from(memberships)
            .where(and(eq(memberships.orgId, org.id), eq(memberships.status, 'active'), inArray(memberships.id, wanted)));
          if (valid.length !== wanted.length) throw badRequest('Assign active members of this organization only');
          const scope = await scopeOf(tx, org.id, membership);
          const outside = wanted.filter((id) => id !== membership.id && !inScope(scope, id));
          if (outside.length) throw forbidden('You can only assign people in your teams or reporting line');

          // FR-4.6 separation of duties: whoever worked an earlier stage of this task cannot take this one.
          if (stage.separateDuties) {
            const earlier = await tx.select({ assigneeId: taskAssignments.assigneeId, name: users.fullName }).from(taskAssignments)
              .innerJoin(pipelineStages, eq(pipelineStages.id, taskAssignments.stageId))
              .innerJoin(memberships, eq(memberships.id, taskAssignments.assigneeId)).innerJoin(users, eq(users.id, memberships.userId))
              .where(and(eq(taskAssignments.taskId, t.id), sql`${pipelineStages.position} < ${stage.position}`, inArray(taskAssignments.assigneeId, wanted)));
            const clash = [...new Map(earlier.map((e) => [e.assigneeId, e.name])).values()];
            if (clash.length && !overrideReason) {
              throw new AppError(409, 'SEPARATION_OF_DUTIES', `${clash.join(', ')} worked on an earlier stage of this task and cannot also do this one. Give a reason to override.`);
            }
            if (clash.length) {
              await audit(tx, { orgId: org.id, actorId: membership.id, action: 'task.duties_override', entityType: 'task', entityId: t.id, changes: { stageId: stage.id, people: clash, reason: overrideReason } });
            }
          }
        }

        const [{ round } = { round: 1 }] = await tx.select({ round: sql<number>`coalesce(max(${taskAssignments.round}), 1)`.mapWith(Number) })
          .from(taskAssignments).where(and(eq(taskAssignments.taskId, t.id), eq(taskAssignments.stageId, stage.id)));
        const current = await tx.select({ id: taskAssignments.id, assigneeId: taskAssignments.assigneeId, status: taskAssignments.status })
          .from(taskAssignments).where(and(eq(taskAssignments.taskId, t.id), eq(taskAssignments.stageId, stage.id), eq(taskAssignments.round, round)));
        const removing = current.filter((a) => !wanted.includes(a.assigneeId));
        if (removing.some((a) => a.status === 'passed')) throw badRequest('Someone who already passed this stage cannot be unassigned');
        await stopForAssignments(tx, removing.map((a) => a.id), 'supervisor');
        if (removing.length) await tx.delete(taskAssignments).where(inArray(taskAssignments.id, removing.map((a) => a.id)));
        const adding = wanted.filter((id) => !current.some((a) => a.assigneeId === id));
        if (adding.length) {
          await tx.insert(taskAssignments).values(adding.map((assigneeId) => ({ taskId: t.id, stageId: stage.id, assigneeId, round, assignedBy: membership.id })));
        }
        await tx.update(tasks).set({ updatedAt: new Date(), version: sql`${tasks.version} + 1` }).where(eq(tasks.id, t.id));
        await notifyAssigned(tx, deps.hub, t.id, stage.id, adding, membership.id);
        if (adding.length || removing.length) {
          await audit(tx, { orgId: org.id, actorId: membership.id, action: 'task.assigned', entityType: 'task', entityId: t.id, changes: { stageId: stage.id, added: adding, removed: removing.map((a) => a.assigneeId) } });
        }
        return { added: adding.length, removed: removing.length };
      });
      return c.json(result);
    })

    // FR-4.3 to 4.7: moving through the pipeline. Each runs in one transaction with the task row locked.
    .post('/:id/pass', async (c) => {
      const { org, membership } = c.var.member;
      const result = await deps.db.transaction(async (tx) => {
        const r = await passStage(tx, await loadForTransition(tx, org.id, c.req.param('id'), membership), membership);
        if (r.advanced) await notifyTurn(tx, deps.hub, c.req.param('id'), membership.id, 'advance');
        return r;
      });
      return c.json(result);
    })
    .post('/:id/send-back', validate('json', sendBackSchema), async (c) => {
      const { org, membership } = c.var.member;
      const { reason, toStageId } = c.req.valid('json');
      const result = await deps.db.transaction(async (tx) => {
        const r = await sendBack(tx, await loadForTransition(tx, org.id, c.req.param('id'), membership), membership, reason, toStageId);
        await notifyTurn(tx, deps.hub, c.req.param('id'), membership.id, 'send_back', reason);
        return r;
      });
      return c.json(result);
    })
    .post('/:id/skip', validate('json', reasonSchema), async (c) => {
      const { org, membership } = c.var.member;
      const result = await deps.db.transaction(async (tx) => {
        const r = await skipStage(tx, await loadForTransition(tx, org.id, c.req.param('id'), membership), membership, c.req.valid('json').reason);
        if (r.advanced) await notifyTurn(tx, deps.hub, c.req.param('id'), membership.id, 'advance');
        return r;
      });
      return c.json(result);
    })
    .post('/:id/cancel', validate('json', reasonSchema), async (c) => {
      const { org, membership } = c.var.member;
      const result = await deps.db.transaction(async (tx) => cancelTask(tx, await loadForTransition(tx, org.id, c.req.param('id'), membership), membership, c.req.valid('json').reason));
      return c.json(result);
    })
    .post('/:id/reopen', validate('json', reopenSchema), async (c) => {
      const { org, membership } = c.var.member;
      const { reason, toStageId } = c.req.valid('json');
      const result = await deps.db.transaction(async (tx) => {
        const r = await reopenTask(tx, await loadForTransition(tx, org.id, c.req.param('id'), membership), membership, reason, toStageId);
        await notifyTurn(tx, deps.hub, c.req.param('id'), membership.id, 'reopen', reason);
        return r;
      });
      return c.json(result);
    })

    .post('/:id/comments', validate('json', commentSchema), async (c) => {
      const { org, membership } = c.var.member;
      const [t] = await deps.db.select({ id: tasks.id, number: tasks.number, title: tasks.title, projectKey: projects.key }).from(tasks)
        .innerJoin(projects, eq(projects.id, tasks.projectId)).where(and(eq(tasks.id, c.req.param('id')), eq(tasks.orgId, org.id))).limit(1);
      if (!t) throw notFound('Task not found');
      const body = c.req.valid('json').body;
      const comment = await deps.db.transaction(async (tx) => {
        const [cm] = await tx.insert(taskComments).values({ taskId: t.id, authorId: membership.id, body })
          .returning({ id: taskComments.id, body: taskComments.body, createdAt: taskComments.createdAt });
        // FR-3.9 / FR-12.1: @mentions notify the people named.
        const named = await mentionedIn(tx, org.id, body);
        await notify(tx, deps.hub, { orgId: org.id, to: named, type: 'mention', entityType: 'task', entityId: t.id, actorId: membership.id,
          payload: taskPayload(t, { excerpt: body.length > 140 ? `${body.slice(0, 140)}…` : body }) });
        return cm!;
      });
      return c.json({ comment }, 201);
    })

    .delete('/:id/comments/:commentId', async (c) => {
      const { org, membership } = c.var.member;
      const [cm] = await deps.db.select({ id: taskComments.id, authorId: taskComments.authorId }).from(taskComments)
        .innerJoin(tasks, eq(tasks.id, taskComments.taskId))
        .where(and(eq(taskComments.id, c.req.param('commentId')), eq(tasks.id, c.req.param('id')), eq(tasks.orgId, org.id))).limit(1);
      if (!cm) throw notFound('Comment not found');
      if (cm.authorId !== membership.id && !atLeast(membership.role, 'admin')) throw forbidden('You can only delete your own comments');
      await deps.db.update(taskComments).set({ deletedAt: new Date() }).where(eq(taskComments.id, cm.id));
      return c.json({ ok: true });
    });

/** /o/:slug/my-tasks — what is waiting on me right now: my open assignment in each task's current stage. */
export const myTaskRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))
    .get('/', async (c) => {
      const { org, membership } = c.var.member;
      const rows = await deps.db.select({
        ...taskColumns,
        projectKey: projects.key, projectName: projects.name, stageName: pipelineStages.name, stageColor: pipelineStages.color,
        assignmentStatus: taskAssignments.status, assignmentId: taskAssignments.id, myTrackedSeconds: taskAssignments.trackedSeconds,
      }).from(taskAssignments)
        .innerJoin(tasks, and(eq(tasks.id, taskAssignments.taskId), eq(tasks.currentStageId, taskAssignments.stageId)))
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .innerJoin(pipelineStages, eq(pipelineStages.id, tasks.currentStageId))
        .where(and(
          eq(tasks.orgId, org.id), eq(taskAssignments.assigneeId, membership.id),
          inArray(taskAssignments.status, ['pending', 'in_progress']), notInArray(tasks.status, ['done', 'cancelled']),
        ))
        .orderBy(priorityRank, sql`${tasks.dueAt} ASC NULLS LAST`, desc(tasks.updatedAt))
        .limit(500);
      return c.json({ tasks: rows });
    });
