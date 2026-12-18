// Module 5 — timers. All start/stop times come from the database clock (BR-4); the database itself
// guarantees one running entry per person (BR-3) and no overlapping entries (BR-5).
import { and, eq, inArray, isNull, max, sql, type SQL } from 'drizzle-orm';
import type { MemberCtx } from '../../context';
import type { DB, Tx } from '../../db/client';
import { memberships, organizations, taskAssignments, tasks, timeEntries, workBreaks, workSessions } from '../../db/schema';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors';

type EndReason = (typeof timeEntries.$inferSelect)['endReason'] & string;
type Actor = MemberCtx['membership'];

/**
 * Ends running entries matching `where`, at `endAt` (default: now), and adds the time to the
 * assignment and task totals in the same transaction, so dashboards never re-sum raw entries.
 */
export async function stopEntries(tx: DB | Tx, where: SQL, reason: EndReason, endAt: SQL = sql`now()`) {
  const rows = await tx.update(timeEntries)
    .set({ endedAt: sql`greatest(${endAt}, ${timeEntries.startedAt})`, endReason: reason })
    .where(and(isNull(timeEntries.endedAt), where))
    .returning({ id: timeEntries.id, taskId: timeEntries.taskId, assignmentId: timeEntries.assignmentId, membershipId: timeEntries.membershipId, orgId: timeEntries.orgId, seconds: timeEntries.durationSeconds });
  await addToTotals(tx, rows.map((r) => ({ taskId: r.taskId, assignmentId: r.assignmentId, seconds: r.seconds ?? 0 })));
  return rows;
}

/** Adds (or, with negative seconds, removes) tracked time on assignments and tasks. */
export async function addToTotals(tx: DB | Tx, items: { taskId: string; assignmentId: string | null; seconds: number }[]) {
  for (const it of items) {
    if (!it.seconds) continue;
    await tx.update(tasks).set({ trackedSeconds: sql`greatest(0, ${tasks.trackedSeconds} + ${it.seconds})` }).where(eq(tasks.id, it.taskId));
    if (it.assignmentId) {
      await tx.update(taskAssignments).set({ trackedSeconds: sql`greatest(0, ${taskAssignments.trackedSeconds} + ${it.seconds})` }).where(eq(taskAssignments.id, it.assignmentId));
    }
  }
}

export const stopForAssignments = (tx: DB | Tx, assignmentIds: string[], reason: EndReason) =>
  assignmentIds.length ? stopEntries(tx, inArray(timeEntries.assignmentId, assignmentIds), reason) : Promise.resolve([]);
export const stopForTask = (tx: DB | Tx, taskId: string, reason: EndReason) =>
  stopEntries(tx, eq(timeEntries.taskId, taskId), reason);
export const stopForMember = (tx: DB | Tx, membershipId: string, reason: EndReason) =>
  stopEntries(tx, eq(timeEntries.membershipId, membershipId), reason);

/**
 * FR-5.1 Start: only on your own assignment in the task's current stage and round.
 * Starting while another timer runs ends that one first (switch_task). Idempotent for the same assignment.
 */
export async function startTimer(tx: Tx, orgId: string, actor: Actor, assignmentId: string) {
  // Lock the member row: two taps from two devices cannot both start a timer.
  await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.id, actor.id)).for('update');
  // Time on tasks never exceeds time at work: no timer during a break or after today's clock-out.
  const [day] = await tx.select({ id: workSessions.id, out: workSessions.clockOutAt }).from(workSessions)
    .where(eq(workSessions.membershipId, actor.id)).orderBy(sql`${workSessions.clockInAt} DESC`).limit(1);
  if (day && !day.out) {
    const [onBreak] = await tx.select({ id: workBreaks.id }).from(workBreaks).where(and(eq(workBreaks.workSessionId, day.id), isNull(workBreaks.endedAt))).limit(1);
    if (onBreak) throw new AppError(409, 'ON_BREAK', 'You are on a break. End it to start the timer.');
  } else if (day?.out && Date.now() - day.out.getTime() < 8 * 3600_000) {
    throw new AppError(409, 'CLOCKED_OUT', 'You have clocked out for today. Clock in again tomorrow, or ask for a fix.');
  }
  const [a] = await tx.select({
    id: taskAssignments.id, assigneeId: taskAssignments.assigneeId, stageId: taskAssignments.stageId, round: taskAssignments.round,
    status: taskAssignments.status, startedAt: taskAssignments.startedAt,
    taskId: tasks.id, taskOrg: tasks.orgId, currentStageId: tasks.currentStageId, taskStatus: tasks.status,
  }).from(taskAssignments).innerJoin(tasks, eq(tasks.id, taskAssignments.taskId)).where(eq(taskAssignments.id, assignmentId)).for('update', { of: tasks }).limit(1);
  if (!a || a.taskOrg !== orgId) throw notFound('Assignment not found');
  if (a.assigneeId !== actor.id) throw forbidden('You can only time your own work');
  if (a.taskStatus === 'done' || a.taskStatus === 'cancelled') throw badRequest(`This task is ${a.taskStatus}`);
  if (a.stageId !== a.currentStageId) throw badRequest('This task is not in your stage right now');
  const [latest] = await tx.select({ n: max(taskAssignments.round) }).from(taskAssignments)
    .where(and(eq(taskAssignments.taskId, a.taskId), eq(taskAssignments.stageId, a.stageId)));
  if (a.round !== latest?.n || (a.status !== 'pending' && a.status !== 'in_progress')) throw badRequest('This assignment is already finished');

  const [running] = await tx.select().from(timeEntries).where(and(eq(timeEntries.membershipId, actor.id), isNull(timeEntries.endedAt))).limit(1);
  if (running?.assignmentId === a.id) return running;
  if (running) await stopEntries(tx, eq(timeEntries.id, running.id), 'switch_task');

  const [entry] = await tx.insert(timeEntries).values({ orgId, membershipId: actor.id, taskId: a.taskId, assignmentId: a.id }).returning();
  await tx.update(taskAssignments).set({ status: 'in_progress', startedAt: a.startedAt ?? sql`now()` }).where(eq(taskAssignments.id, a.id));
  if (a.taskStatus === 'open') await tx.update(tasks).set({ status: 'in_progress', updatedAt: new Date() }).where(eq(tasks.id, a.taskId));
  return entry!;
}

/**
 * FR-5.6 background job (every minute): ask "Still working?" after the org's check-in interval; when a
 * question goes unanswered for 10 minutes, end the entry at the moment it was asked; stop any timer that
 * has run longer than max_timer_hours. Idempotent: safe to run twice.
 */
export async function runTimerJobs(db: DB, now: Date = new Date()) {
  return db.transaction(async (tx) => {
    const prompted = await tx.update(timeEntries).set({ promptedAt: now })
      .where(and(isNull(timeEntries.endedAt), isNull(timeEntries.promptedAt), sql`coalesce(${timeEntries.confirmedAt}, ${timeEntries.startedAt}) <= ${now}::timestamptz - make_interval(mins => (SELECT ${organizations.checkinIntervalMinutes} FROM ${organizations} WHERE ${organizations.id} = ${timeEntries.orgId}))`))
      .returning({ id: timeEntries.id, m: timeEntries.membershipId, orgId: timeEntries.orgId });
    const missed = await stopEntries(tx, sql`${timeEntries.promptedAt} <= ${now}::timestamptz - interval '10 minutes'`, 'checkin_missed', sql`${timeEntries.promptedAt}`);
    const tooLong = await stopEntries(tx,
      sql`${timeEntries.startedAt} <= ${now}::timestamptz - make_interval(hours => (SELECT ${organizations.maxTimerHours} FROM ${organizations} WHERE ${organizations.id} = ${timeEntries.orgId}))`,
      'max_hours',
      sql`${timeEntries.startedAt} + make_interval(hours => (SELECT ${organizations.maxTimerHours} FROM ${organizations} WHERE ${organizations.id} = ${timeEntries.orgId}))`);
    // Whose timer changed, so their devices (and presence) can update straight away.
    const touched = new Map<string, string>();
    for (const r of prompted) touched.set(r.m, r.orgId);
    for (const r of [...missed, ...tooLong]) touched.set(r.membershipId, r.orgId);
    return { prompted: prompted.length, missed: missed.length, tooLong: tooLong.length, touched };
  });
}

export const assertManualAllowed = async (db: DB | Tx, orgId: string) => {
  const [o] = await db.select({ allow: organizations.allowManualTime }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!o?.allow) throw new AppError(403, 'FORBIDDEN', 'This organization only accepts time from timers');
};
