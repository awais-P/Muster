// Module 4 — the pipeline engine. Every stage change of a task goes through here, inside one transaction,
// and is recorded in task_transitions (append-only). Rules: spec §3.4.2 and FR-4.3 … FR-4.8.
import { and, asc, eq, inArray, max, sql } from 'drizzle-orm';
import type { MemberCtx } from '../../context';
import type { Tx } from '../../db/client';
import { bugReports, pipelineStages, projects, taskAssignments, tasks, taskTransitions } from '../../db/schema';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors';
import { canManageProject } from '../projects/routes';
import { stopForAssignments, stopForTask } from '../time/service';

type Stage = typeof pipelineStages.$inferSelect;
type Actor = MemberCtx['membership'];

/** Bug statuses that still need work or verification; `verified` and `closed` count as resolved (spec §3.4.3). */
export const OPEN_BUG_STATUSES = ['open', 'in_progress', 'fixed', 'reopened'] as const;

/** Open bug reports on a task: they route it into Bug Fix and hold it before Final Approval (FR-4.5, FR-6.6). */
export async function openBugCount(tx: Tx, taskId: string): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(bugReports)
    .where(and(eq(bugReports.taskId, taskId), inArray(bugReports.status, [...OPEN_BUG_STATUSES])));
  return r?.n ?? 0;
}

/** Loads the task (row-locked), its project and its ordered stages, and works out what the actor may do. */
export async function loadForTransition(tx: Tx, orgId: string, taskId: string, actor: Actor) {
  const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId))).for('update').limit(1);
  if (!task) throw notFound('Task not found');
  const [project] = await tx.select().from(projects).where(eq(projects.id, task.projectId)).limit(1);
  const stages = await tx.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, project!.pipelineId)).orderBy(asc(pipelineStages.position));
  const current = stages.find((s) => s.id === task.currentStageId);
  if (!current) throw new AppError(409, 'CONFLICT', 'This task’s stage no longer exists in the pipeline');
  const round = await latestRound(tx, task.id, current.id);
  const roundRows = await tx.select().from(taskAssignments)
    .where(and(eq(taskAssignments.taskId, task.id), eq(taskAssignments.stageId, current.id), eq(taskAssignments.round, round)));
  const mine = roundRows.find((a) => a.assigneeId === actor.id && (a.status === 'pending' || a.status === 'in_progress'));
  const isManager = await canManageProject(tx, actor, project!);
  return { task, project: project!, stages, current, round, roundRows, mine, isManager };
}
type Ctx = Awaited<ReturnType<typeof loadForTransition>>;

async function latestRound(tx: Tx, taskId: string, stageId: string) {
  const [r] = await tx.select({ n: max(taskAssignments.round) }).from(taskAssignments)
    .where(and(eq(taskAssignments.taskId, taskId), eq(taskAssignments.stageId, stageId)));
  return r?.n ?? 1;
}

const log = (tx: Tx, v: typeof taskTransitions.$inferInsert) => tx.insert(taskTransitions).values(v);
/** Every task update in the engine; a stage change also restarts the "time in stage" clock (FR-7.3 stuck tasks). */
const touch = (tx: Tx, taskId: string, set: Partial<typeof tasks.$inferInsert> = {}) =>
  tx.update(tasks).set({ ...set, ...(set.currentStageId ? { stageEnteredAt: sql`now()` } : {}), updatedAt: new Date(), version: sql`${tasks.version} + 1` }).where(eq(tasks.id, taskId));

/**
 * Entering a stage: if its latest round was already worked on (passed / sent back), start a new round
 * with the same people; if nobody was ever assigned, use the stage's default assignee.
 */
async function enterStage(tx: Tx, taskId: string, stage: Stage, actorId: string | null) {
  const round = await latestRound(tx, taskId, stage.id);
  const rows = await tx.select({ assigneeId: taskAssignments.assigneeId, status: taskAssignments.status }).from(taskAssignments)
    .where(and(eq(taskAssignments.taskId, taskId), eq(taskAssignments.stageId, stage.id), eq(taskAssignments.round, round)));
  if (stage.skipWhenNoBugs) {
    // Bug Fix (FR-6.6): the people fixing the open bugs work this stage, so their timers count toward it.
    const fixers = (await tx.selectDistinct({ id: bugReports.assignedTo }).from(bugReports)
      .where(and(eq(bugReports.taskId, taskId), inArray(bugReports.status, [...OPEN_BUG_STATUSES]))))
      .map((f) => f.id).filter((id): id is string => !!id);
    if (fixers.length) {
      // Untouched round (or none yet): add the missing fixers to it. A worked round: start the next one with the current fixers.
      const reuse = rows.every((r) => r.status === 'pending');
      const people = reuse ? fixers.filter((id) => !rows.some((r) => r.assigneeId === id)) : fixers;
      if (people.length) await tx.insert(taskAssignments).values(people.map((assigneeId) => ({ taskId, stageId: stage.id, assigneeId, round: reuse ? round : round + 1, assignedBy: actorId })));
      return;
    }
  }
  if (!rows.length) {
    if (stage.defaultAssigneeId) await tx.insert(taskAssignments).values({ taskId, stageId: stage.id, assigneeId: stage.defaultAssigneeId, round, assignedBy: actorId });
    return;
  }
  if (rows.every((r) => r.status === 'pending')) return; // pre-assigned and untouched: keep it
  const people = [...new Set(rows.map((r) => r.assigneeId))];
  await tx.insert(taskAssignments).values(people.map((assigneeId) => ({ taskId, stageId: stage.id, assigneeId, round: round + 1, assignedBy: actorId })));
}

/** Closes the open assignments of the current round with the given status, ending any running timers on the task. */
async function closeRound(tx: Tx, c: Ctx, status: 'passed' | 'sent_back' | 'skipped', why: 'stop' | 'supervisor') {
  await stopForTask(tx, c.task.id, why); // FR-5.4: leaving a stage ends every timer on the task
  const open = c.roundRows.filter((a) => a.status === 'pending' || a.status === 'in_progress').map((a) => a.id);
  if (open.length) await tx.update(taskAssignments).set({ status, completedAt: new Date() }).where(inArray(taskAssignments.id, open));
}

export type MoveResult = { advanced: boolean; stageId: string; status: string; passes?: number; required?: number; blockedBy?: number };

/**
 * Moves the task forward from `from`: auto-skips Bug Fix when no bugs are open, stops at a gate while
 * bugs are open, finishes on the done stage. `kind` is how the first step is recorded (advance or skip).
 */
async function moveForward(tx: Tx, c: Ctx, actorId: string | null, kind: 'advance' | 'skip', reason: string | null): Promise<MoveResult> {
  const bugs = await openBugCount(tx, c.task.id);
  let from = c.current;
  let firstKind: 'advance' | 'skip' = kind;
  for (const next of c.stages.filter((s) => s.position > c.current.position)) {
    if (next.blockOnOpenBugs && bugs > 0) {
      await touch(tx, c.task.id, { status: 'blocked' });
      return { advanced: false, stageId: from.id, status: 'blocked', blockedBy: bugs };
    }
    if (next.kind === 'done') {
      await log(tx, { taskId: c.task.id, fromStageId: from.id, toStageId: next.id, kind: 'complete', actorId, reason: firstKind === 'skip' ? reason : null });
      await touch(tx, c.task.id, { currentStageId: next.id, status: 'done', completedAt: new Date() });
      return { advanced: true, stageId: next.id, status: 'done' };
    }
    if (next.skipWhenNoBugs && bugs === 0) {
      await log(tx, { taskId: c.task.id, fromStageId: from.id, toStageId: next.id, kind: firstKind, actorId, reason: firstKind === 'skip' ? reason : null });
      await log(tx, { taskId: c.task.id, fromStageId: next.id, toStageId: null, kind: 'skip', actorId: null, reason: 'No open bug reports' });
      from = next;
      firstKind = 'advance';
      continue;
    }
    await log(tx, { taskId: c.task.id, fromStageId: from.id, toStageId: next.id, kind: firstKind, actorId, reason: firstKind === 'skip' ? reason : null });
    await touch(tx, c.task.id, { currentStageId: next.id, status: 'open' });
    await enterStage(tx, c.task.id, next, actorId);
    return { advanced: true, stageId: next.id, status: 'open' };
  }
  throw new AppError(409, 'CONFLICT', 'This pipeline has no Done stage');
}

const assertActive = (c: Ctx) => {
  if (c.task.status === 'done' || c.task.status === 'cancelled') throw badRequest(`This task is ${c.task.status}. Reopen it first.`);
};

/** FR-4.3 — an assignee passes their part; the stage advances once enough people have passed. A manager can pass the whole stage. */
export async function passStage(tx: Tx, c: Ctx, actor: Actor): Promise<MoveResult> {
  assertActive(c);
  if (c.current.kind === 'done') throw badRequest('This task is already done');
  if (c.current.blockOnOpenBugs) {
    const bugs = await openBugCount(tx, c.task.id);
    if (bugs > 0) throw new AppError(409, 'OPEN_BUGS', `${bugs} open bug report${bugs === 1 ? '' : 's'} must be verified or closed before ${c.current.name} can pass`);
  }
  if (c.mine) {
    await stopForAssignments(tx, [c.mine.id], 'stop');
    await tx.update(taskAssignments).set({ status: 'passed', completedAt: new Date() }).where(eq(taskAssignments.id, c.mine.id));
    const passes = c.roundRows.filter((a) => a.status === 'passed').length + 1;
    const required = c.current.requiredPasses; // strict: "QA needs 2" means two people, even if only one is assigned yet
    if (passes < required) {
      await touch(tx, c.task.id);
      return { advanced: false, stageId: c.current.id, status: c.task.status, passes, required };
    }
    // Enough passes: the rest of this round is no longer needed (otherwise it lingers as "pending" in My Tasks forever).
    const rest = c.roundRows.filter((a) => a.id !== c.mine!.id && (a.status === 'pending' || a.status === 'in_progress')).map((a) => a.id);
    if (rest.length) {
      await stopForAssignments(tx, rest, 'stop');
      await tx.update(taskAssignments).set({ status: 'skipped', completedAt: new Date() }).where(inArray(taskAssignments.id, rest));
    }
    const moved = await moveForward(tx, c, actor.id, 'advance', null);
    if (moved.advanced) await stopForTask(tx, c.task.id, 'stop');
    return moved;
  }
  if (!c.isManager) throw forbidden('Only people assigned to this stage, or its supervisors, can pass it');
  await closeRound(tx, c, 'skipped', 'supervisor');
  return moveForward(tx, c, actor.id, 'advance', null);
}

/** FR-4.4 — send back to an earlier stage with a reason; that stage starts a new round with the same people. */
export async function sendBack(tx: Tx, c: Ctx, actor: Actor, reason: string, toStageId?: string): Promise<MoveResult> {
  assertActive(c);
  if (!c.current.canSendBack) throw badRequest(`Tasks cannot be sent back from ${c.current.name}`);
  if (!c.mine && !c.isManager) throw forbidden('Only people assigned to this stage, or its supervisors, can send it back');
  const targetId = toStageId ?? c.current.sendBackToId ?? c.stages[0]!.id;
  const target = c.stages.find((s) => s.id === targetId);
  if (!target || target.position >= c.current.position) throw badRequest('Tasks can only be sent back to an earlier stage');
  await closeRound(tx, c, 'sent_back', c.mine ? 'stop' : 'supervisor');
  await log(tx, { taskId: c.task.id, fromStageId: c.current.id, toStageId: target.id, kind: 'send_back', actorId: actor.id, reason });
  await touch(tx, c.task.id, { currentStageId: target.id, status: 'open', sendBackCount: sql`${tasks.sendBackCount} + 1` as unknown as number });
  await enterStage(tx, c.task.id, target, actor.id);
  return { advanced: false, stageId: target.id, status: 'open' };
}

/** FR-4.7 — a supervisor skips the current stage with a reason. */
export async function skipStage(tx: Tx, c: Ctx, actor: Actor, reason: string): Promise<MoveResult> {
  assertActive(c);
  if (!c.isManager) throw forbidden('Only this project’s supervisors can skip a stage');
  if (c.current.kind === 'done') throw badRequest('This task is already done');
  if (c.current.blockOnOpenBugs) {
    const bugs = await openBugCount(tx, c.task.id);
    if (bugs > 0) throw new AppError(409, 'OPEN_BUGS', `${bugs} open bug report${bugs === 1 ? '' : 's'} must be verified or closed before ${c.current.name} can be skipped`);
  }
  await closeRound(tx, c, 'skipped', 'supervisor');
  return moveForward(tx, c, actor.id, 'skip', reason);
}

export async function cancelTask(tx: Tx, c: Ctx, actor: Actor, reason: string) {
  if (!c.isManager) throw forbidden('Only this project’s supervisors can cancel a task');
  if (c.task.status === 'cancelled') return { status: 'cancelled' };
  await closeRound(tx, c, 'skipped', 'supervisor');
  await log(tx, { taskId: c.task.id, fromStageId: c.current.id, toStageId: null, kind: 'cancel', actorId: actor.id, reason });
  await touch(tx, c.task.id, { status: 'cancelled' });
  return { status: 'cancelled' };
}

/** Brings a done or cancelled task back to a working stage (default: the last stage before Done, or where it stopped). */
export async function reopenTask(tx: Tx, c: Ctx, actor: Actor, reason: string, toStageId?: string) {
  if (!c.isManager) throw forbidden('Only this project’s supervisors can reopen a task');
  if (c.task.status !== 'done' && c.task.status !== 'cancelled') throw badRequest('Only done or cancelled tasks can be reopened');
  const working = c.stages.filter((s) => s.kind !== 'done');
  const target = toStageId ? working.find((s) => s.id === toStageId)
    : c.current.kind === 'done' ? working[working.length - 1] : c.current;
  if (!target) throw badRequest('Choose a working stage to reopen into');
  if (target.blockOnOpenBugs) {
    const bugs = await openBugCount(tx, c.task.id);
    if (bugs > 0) throw new AppError(409, 'OPEN_BUGS', `${bugs} open bug report${bugs === 1 ? ' is' : 's are'} still open: reopen into an earlier stage (e.g. Bug Fix) instead`);
  }
  await log(tx, { taskId: c.task.id, fromStageId: c.current.id, toStageId: target.id, kind: 'reopen', actorId: actor.id, reason });
  await touch(tx, c.task.id, { currentStageId: target.id, status: 'open', completedAt: null });
  await enterStage(tx, c.task.id, target, actor.id);
  return { status: 'open', stageId: target.id };
}

/**
 * A task waiting at a bug gate moves on by itself once its last open bug is verified or closed
 * (called from the bug routes in the same transaction). Recorded as an automatic advance.
 */
export async function releaseIfClear(tx: Tx, orgId: string, taskId: string) {
  const c = await loadForTransition(tx, orgId, taskId, { id: '', role: 'member' });
  if (c.task.status !== 'blocked' || (await openBugCount(tx, taskId)) > 0) return null;
  const moved = await moveForward(tx, c, null, 'advance', null);
  if (moved.advanced) await stopForTask(tx, taskId, 'stop');
  return moved;
}
