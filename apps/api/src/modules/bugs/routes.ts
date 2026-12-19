// /o/:slug/bugs — Module 6: bug reports (BTR). Lifecycle and permissions follow spec §3.4.3 and FR-6.1 … 6.7.
import { and, asc, desc, eq, exists, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  atLeast, attributeBugSchema, bugFilterSchema, closeBugSchema, createBugSchema, disputeBugSchema, reopenBugSchema, updateBugSchema,
} from '@muster/shared';
import type { AppEnv, Deps, MemberCtx } from '../../context';
import type { DB, Tx } from '../../db/client';
import { bugReports, memberships, organizations, pipelineStages, projects, taskAssignments, tasks } from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { scopeOf } from '../members/scope';
import { canManageProject } from '../projects/routes';
import { OPEN_BUG_STATUSES, releaseIfClear } from '../tasks/engine';
import { bugPayload, notify, notifyTurn } from '../notifications/service';

type Me = MemberCtx['membership'];
type Bug = typeof bugReports.$inferSelect;
type Status = Bug['status'];
const RAISE_KINDS = ['qa', 'review', 'approval'] as const;

/** What the caller is on this task: manager of its project, and the stage kinds they were assigned to (any round). */
async function roleOnTask(db: DB | Tx, orgId: string, taskId: string, me: Me) {
  const [t] = await db.select({
    id: tasks.id, status: tasks.status, currentStageId: tasks.currentStageId, pipelineId: projects.pipelineId,
    teamId: projects.teamId, createdBy: projects.createdBy,
  }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId))).limit(1);
  if (!t) throw notFound('Task not found');
  const kinds = new Set((await db.selectDistinct({ kind: pipelineStages.kind }).from(taskAssignments)
    .innerJoin(pipelineStages, eq(pipelineStages.id, taskAssignments.stageId))
    .where(and(eq(taskAssignments.taskId, taskId), eq(taskAssignments.assigneeId, me.id)))).map((r) => r.kind));
  const isManager = await canManageProject(db, me, t);
  return { task: t, kinds, isManager, isPart: kinds.size > 0 };
}
type Role = Awaited<ReturnType<typeof roleOnTask>>;

/** What the caller may do with one bug — sent to the UI so buttons match the server's rules. */
function permissions(b: Bug, me: Me, r: Role) {
  const reporter = b.raisedBy === me.id, fixer = b.assignedTo === me.id, tester = r.kinds.has('qa');
  const closed = b.status === 'closed';
  return {
    edit: !closed && (r.isManager || reporter),
    assign: !closed && r.isManager,
    start: (b.status === 'open' || b.status === 'reopened') && (fixer || r.isManager),
    fix: (b.status === 'open' || b.status === 'in_progress' || b.status === 'reopened') && (fixer || r.isManager),
    // The person who fixed it never signs off their own fix.
    verify: b.status === 'fixed' && !fixer && (reporter || tester || r.isManager),
    reopen: (b.status === 'fixed' || b.status === 'verified') && (reporter || tester || r.isManager),
    close: !closed && (r.isManager || reporter),
    attribute: r.isManager,
    dispute: b.responsibleId === me.id && (b.attribution === 'pending' || b.attribution === 'confirmed'),
  };
}
type Action = keyof ReturnType<typeof permissions>;

/** FR-6.7 visibility: Admins see all; others see bugs on tasks they are part of, bugs they raised / fix / caused, and bugs of people in their scope. */
async function visibleWhere(db: DB | Tx, orgId: string, me: Me): Promise<SQL | undefined> {
  if (atLeast(me.role, 'admin')) return undefined;
  const scope = await scopeOf(db, orgId, me);
  const people = [me.id, ...(scope ?? [])];
  return or(
    inArray(bugReports.raisedBy, people), inArray(bugReports.assignedTo, people), eq(bugReports.responsibleId, me.id),
    exists(db.select({ x: sql`1` }).from(taskAssignments).where(and(eq(taskAssignments.taskId, bugReports.taskId), inArray(taskAssignments.assigneeId, people)))),
  );
}

async function loadBug(db: DB | Tx, orgId: string, id: string, me: Me, lock = false) {
  const q = db.select().from(bugReports).where(and(eq(bugReports.id, id), eq(bugReports.orgId, orgId))).limit(1);
  const [b] = lock ? await q.for('update') : await q;
  if (!b) throw notFound('Bug not found');
  const role = await roleOnTask(db, orgId, b.taskId, me);
  const can = permissions(b, me, role);
  if (!role.isManager && !role.isPart && b.raisedBy !== me.id && b.assignedTo !== me.id && b.responsibleId !== me.id) {
    const vis = await visibleWhere(db, orgId, me);
    const [ok] = await db.select({ id: bugReports.id }).from(bugReports).where(and(eq(bugReports.id, b.id), vis)).limit(1);
    if (!ok) throw notFound('Bug not found');
  }
  return { bug: b, role, can };
}

const assertCan = (can: Record<Action, boolean>, action: Action, msg: string) => { if (!can[action]) throw forbidden(msg); };

/** FR-6.2 default fixer: the developer on the latest round of the task's first work stage. */
async function defaultFixer(db: DB | Tx, taskId: string, pipelineId: string) {
  const [row] = await db.select({ id: taskAssignments.assigneeId }).from(taskAssignments)
    .innerJoin(pipelineStages, eq(pipelineStages.id, taskAssignments.stageId))
    .where(and(eq(taskAssignments.taskId, taskId), eq(pipelineStages.pipelineId, pipelineId), eq(pipelineStages.kind, 'work'), sql`${pipelineStages.skipWhenNoBugs} = false`))
    .orderBy(asc(pipelineStages.position), desc(taskAssignments.round), asc(taskAssignments.id)).limit(1);
  return row?.id ?? null;
}

async function assertActiveMember(db: DB | Tx, orgId: string, id: string) {
  const [m] = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.id, id), eq(memberships.orgId, orgId), eq(memberships.status, 'active'))).limit(1);
  if (!m) throw badRequest('Choose an active member of this organization', { assignedTo: 'Choose an active member' });
}

const listColumns = {
  id: bugReports.id, number: bugReports.number, title: bugReports.title, severity: bugReports.severity, status: bugReports.status,
  closeReason: bugReports.closeReason, reopenCount: bugReports.reopenCount, raisedBy: bugReports.raisedBy, assignedTo: bugReports.assignedTo,
  createdAt: bugReports.createdAt, updatedAt: bugReports.updatedAt,
  taskId: tasks.id, taskNumber: tasks.number, taskTitle: tasks.title, projectKey: projects.key,
};

export const bugRoutes = (deps: Deps) => {
  const { db } = deps;

  /** Every status change: one transaction, bug row locked, audited; a cleared gate releases the task (FR-4.5). */
  async function change(ctx: MemberCtx, id: string, action: Action, apply: (b: Bug, tx: Tx) => Partial<typeof bugReports.$inferInsert> | Promise<Partial<typeof bugReports.$inferInsert>>, details?: Record<string, unknown>) {
    const { org, membership } = ctx;
    return db.transaction(async (tx) => {
      const { bug, can } = await loadBug(tx, org.id, id, membership, true);
      assertCan(can, action, actionError[action]);
      if (action === 'reopen') {
        const [t] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, bug.taskId)).limit(1);
        if (t && (t.status === 'done' || t.status === 'cancelled')) throw badRequest(`The task is ${t.status}. Reopen the task first, then this bug.`);
      }
      const set = await apply(bug, tx);
      const [updated] = await tx.update(bugReports).set({ ...set, updatedAt: new Date() }).where(eq(bugReports.id, bug.id)).returning();
      await audit(tx, { orgId: org.id, actorId: membership.id, action: `bug.${action}`, entityType: 'bug', entityId: bug.id,
        changes: { number: bug.number, from: bug.status, to: updated!.status, ...details } });
      const released = updated!.status === 'verified' || updated!.status === 'closed' ? await releaseIfClear(tx, org.id, bug.taskId) : null;
      if (released?.advanced) await notifyTurn(tx, deps.hub, bug.taskId, membership.id, 'advance');
      // FR-12.1: the reporter hears a fix is ready to verify; the fixer hears it was verified or reopened.
      const who = action === 'fix' ? bug.raisedBy : action === 'verify' || action === 'reopen' ? updated!.assignedTo : null;
      const type = action === 'fix' ? 'bug_fixed' as const : action === 'verify' ? 'bug_verified' as const : 'bug_reopened' as const;
      if (who) await notify(tx, deps.hub, { orgId: org.id, to: [who], type, entityType: 'bug', entityId: bug.id, actorId: membership.id, payload: { ...(await bugPayload(tx, updated!)), ...(details?.reason ? { reason: details.reason } : {}) } });
      return { bug: updated!, taskMoved: released?.advanced ?? false };
    });
  }

  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    // FR-6.7 list with filters. `status=active` means every open state.
    .get('/', validate('query', bugFilterSchema), async (c) => {
      const { org, membership } = c.var.member;
      const f = c.req.valid('query');
      const where = and(
        eq(bugReports.orgId, org.id),
        await visibleWhere(db, org.id, membership),
        f.status === 'active' ? inArray(bugReports.status, [...OPEN_BUG_STATUSES]) : f.status ? eq(bugReports.status, f.status) : undefined,
        f.severity ? eq(bugReports.severity, f.severity) : undefined,
        f.projectKey ? eq(projects.key, f.projectKey) : undefined,
        f.assigneeId ? eq(bugReports.assignedTo, f.assigneeId) : undefined,
        f.taskId ? eq(bugReports.taskId, f.taskId) : undefined,
        f.q ? (/^(btr-)?\d+$/i.test(f.q) ? eq(bugReports.number, Number(f.q.replace(/\D/g, ''))) : ilike(bugReports.title, `%${f.q.replace(/[%_\\]/g, '\\$&')}%`)) : undefined,
      );
      const rows = await db.select(listColumns).from(bugReports)
        .innerJoin(tasks, eq(tasks.id, bugReports.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(where)
        .orderBy(sql`CASE ${bugReports.severity} WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`, desc(bugReports.number))
        .limit(500);
      return c.json({ bugs: rows });
    })

    .post('/', validate('json', createBugSchema), async (c) => {
      const { org, membership } = c.var.member;
      const body = c.req.valid('json');
      const bug = await db.transaction(async (tx) => {
        const role = await roleOnTask(tx, org.id, body.taskId, membership);
        if (!role.isManager && !RAISE_KINDS.some((k) => role.kinds.has(k))) throw forbidden('Only testers, reviewers and supervisors of this task can raise bugs on it');
        if (role.task.status === 'done' || role.task.status === 'cancelled') throw badRequest(`This task is ${role.task.status}. Reopen it first.`);
        // Only supervisors choose the fixer; everyone else gets the task's developer (FR-6.2).
        const chosen = role.isManager && body.assignedTo !== undefined;
        const assignedTo = chosen ? body.assignedTo ?? null : await defaultFixer(tx, role.task.id, role.task.pipelineId);
        if (chosen && assignedTo) await assertActiveMember(tx, org.id, assignedTo);
        const [n] = await tx.update(organizations).set({ nextBugNumber: sql`${organizations.nextBugNumber} + 1` })
          .where(eq(organizations.id, org.id)).returning({ n: sql<number>`${organizations.nextBugNumber} - 1` });
        const [b] = await tx.insert(bugReports).values({
          orgId: org.id, taskId: role.task.id, number: Number(n!.n), title: body.title, steps: body.steps ?? null, description: body.description ?? null,
          severity: body.severity, foundInStageId: role.task.currentStageId, raisedBy: membership.id, assignedTo,
        }).returning();
        await audit(tx, { orgId: org.id, actorId: membership.id, action: 'bug.raised', entityType: 'bug', entityId: b!.id, changes: { number: b!.number, taskId: b!.taskId, severity: b!.severity, assignedTo } });
        await notify(tx, deps.hub, { orgId: org.id, to: [assignedTo], type: 'bug_assigned', entityType: 'bug', entityId: b!.id, actorId: membership.id,
          payload: { ...(await bugPayload(tx, b!)), severity: b!.severity }, urgent: b!.severity === 'critical' });
        return b!;
      });
      return c.json({ bug }, 201);
    })

    .get('/:id', async (c) => {
      const { org, membership } = c.var.member;
      const { bug, can } = await loadBug(db, org.id, c.req.param('id'), membership);
      const [[task], [dup], [stage]] = await Promise.all([
        db.select({ id: tasks.id, number: tasks.number, title: tasks.title, status: tasks.status, projectKey: projects.key, projectName: projects.name })
          .from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(eq(tasks.id, bug.taskId)).limit(1),
        bug.duplicateOfId ? db.select({ id: bugReports.id, number: bugReports.number, title: bugReports.title }).from(bugReports).where(eq(bugReports.id, bug.duplicateOfId)).limit(1) : Promise.resolve([]),
        bug.foundInStageId ? db.select({ name: pipelineStages.name, color: pipelineStages.color }).from(pipelineStages).where(eq(pipelineStages.id, bug.foundInStageId)).limit(1) : Promise.resolve([]),
      ]);
      return c.json({ bug, task: task!, duplicateOf: dup ?? null, foundIn: stage ?? null, can });
    })

    .patch('/:id', validate('json', updateBugSchema), async (c) => {
      const { org, membership } = c.var.member;
      const body = c.req.valid('json');
      const bug = await db.transaction(async (tx) => {
        const { bug: b, can } = await loadBug(tx, org.id, c.req.param('id'), membership, true);
        const { assignedTo, ...fields } = body;
        if (Object.keys(fields).length) assertCan(can, 'edit', 'Only the reporter or a supervisor can edit this bug');
        if (assignedTo !== undefined) {
          assertCan(can, 'assign', 'Only a supervisor can change who fixes this bug');
          if (assignedTo) await assertActiveMember(tx, org.id, assignedTo);
        }
        const [u] = await tx.update(bugReports).set({ ...fields, ...(assignedTo !== undefined ? { assignedTo } : {}), updatedAt: new Date() }).where(eq(bugReports.id, b.id)).returning();
        if (assignedTo !== undefined && assignedTo !== b.assignedTo) {
          await audit(tx, { orgId: org.id, actorId: membership.id, action: 'bug.assigned', entityType: 'bug', entityId: b.id, changes: { number: b.number, from: b.assignedTo, to: assignedTo } });
          await notify(tx, deps.hub, { orgId: org.id, to: [assignedTo], type: 'bug_assigned', entityType: 'bug', entityId: b.id, actorId: membership.id, payload: { ...(await bugPayload(tx, u!)), severity: u!.severity } });
        }
        return u!;
      });
      return c.json({ bug });
    })

    // ── Lifecycle (spec §3.4.3) ──
    .post('/:id/start', async (c) => c.json(await change(c.var.member, c.req.param('id'), 'start', () => ({ status: 'in_progress' }))))
    .post('/:id/fix', async (c) => c.json(await change(c.var.member, c.req.param('id'), 'fix', () => ({ status: 'fixed', resolvedAt: new Date() }))))
    .post('/:id/verify', async (c) => c.json(await change(c.var.member, c.req.param('id'), 'verify', () => ({ status: 'verified', verifiedAt: new Date() }))))
    .post('/:id/reopen', validate('json', reopenBugSchema), async (c) => {
      const { reason } = c.req.valid('json');
      return c.json(await change(c.var.member, c.req.param('id'), 'reopen',
        (b) => ({ status: 'reopened', reopenCount: b.reopenCount + 1, resolvedAt: null, verifiedAt: null }), { reason }));
    })
    .post('/:id/close', validate('json', closeBugSchema), async (c) => {
      const { org } = c.var.member;
      const { reason, duplicateOfNumber, note } = c.req.valid('json');
      return c.json(await change(c.var.member, c.req.param('id'), 'close', async (b, tx) => {
        let duplicateOfId: string | null = null;
        if (reason === 'duplicate') {
          const [orig] = await tx.select({ id: bugReports.id }).from(bugReports).where(and(eq(bugReports.orgId, org.id), eq(bugReports.number, duplicateOfNumber!))).limit(1);
          if (!orig || orig.id === b.id) throw badRequest('That BTR number does not exist', { duplicateOfNumber: 'Enter another bug’s BTR number' });
          duplicateOfId = orig.id;
        }
        return { status: 'closed' as Status, closeReason: reason, duplicateOfId, closedAt: new Date() };
      }, { reason, duplicateOfNumber, note }));
    })

    // ── Attribution (FR-6.5): only confirmed attributions count in quality metrics ──
    .put('/:id/attribution', validate('json', attributeBugSchema), async (c) => {
      const { org } = c.var.member;
      const { responsibleId, attribution } = c.req.valid('json');
      if (attribution !== 'none' && !responsibleId) throw badRequest('Choose whose work it came from', { responsibleId: 'Choose a member' });
      if (responsibleId) await assertActiveMember(db, org.id, responsibleId).catch(() => { throw badRequest('Choose a member of this organization', { responsibleId: 'Choose a member' }); });
      return c.json(await change(c.var.member, c.req.param('id'), 'attribute', (b) => ({
        responsibleId: attribution === 'none' ? null : responsibleId,
        attribution,
        // A new person or a fresh decision clears the previous dispute note.
        attributionNote: responsibleId === b.responsibleId && attribution !== 'none' ? b.attributionNote : null,
      }), { responsibleId, attribution }));
    })
    .post('/:id/dispute', validate('json', disputeBugSchema), async (c) => {
      const { note } = c.req.valid('json');
      return c.json(await change(c.var.member, c.req.param('id'), 'dispute', () => ({ attribution: 'disputed', attributionNote: note }), { note }));
    });
};

const actionError: Record<Action, string> = {
  edit: 'Only the reporter or a supervisor can edit this bug',
  assign: 'Only a supervisor can change who fixes this bug',
  start: 'Only the assigned fixer can start an open bug',
  fix: 'Only the assigned fixer or a supervisor can mark this bug fixed',
  verify: 'Only the reporter, a tester on the task or a supervisor can verify a fixed bug — and not the person who fixed it',
  reopen: 'Only the reporter, a tester or a supervisor can reopen a fixed or verified bug',
  close: 'Only the reporter or a supervisor can close this bug',
  attribute: 'Only this project’s supervisors can record attribution',
  dispute: 'Only the person it is attributed to can dispute it',
};

