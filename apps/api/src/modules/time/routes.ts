// /o/:slug/time — Module 5: timers, corrections, forgotten-time requests, weekly timesheets, approvals.
import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  atLeast, createTimeRequestSchema, decideSchema, decideWeekSchema, deleteEntrySchema, editEntrySchema,
  entriesQuerySchema, reopenWeekSchema, startTimerSchema, submitWeekSchema, weekQuerySchema,
} from '@muster/shared';
import type { AppEnv, Deps, MemberCtx } from '../../context';
import type { DB, Tx } from '../../db/client';
import { memberships, organizations, pipelineStages, projects, taskAssignments, tasks, timeEntries, timeRequests, timesheets, users } from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { rowsOf } from '../../lib/sql';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { inScope, scopeOf } from '../members/scope';
import { applyWorkdayCorrection } from '../attendance/service';
import { addToTotals, assertManualAllowed, startTimer, stopForMember } from './service';
import { notify, reviewersOf } from '../notifications/service';

type Me = MemberCtx['membership'];
const REQUEST_WINDOW_DAYS = 14;

/** Postgres exclusion_violation: the no-overlap rule (BR-5) refused the entry. */
function overlapToConflict(err: unknown): never {
  const e = err as { code?: string; cause?: { code?: string } };
  if (e?.code === '23P01' || e?.cause?.code === '23P01') throw conflict('This time overlaps time already recorded for that person');
  throw err;
}

const orgTz = async (db: DB | Tx, orgId: string) => {
  const [o] = await db.select({ tz: organizations.timezone }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  return o?.tz ?? 'UTC';
};

/** Monday of the week containing `at` (or the given date), in the organization's time zone, as YYYY-MM-DD. */
async function weekStart(db: DB | Tx, tz: string, at: string | Date | null) {
  const expr = at === null ? sql`(now() AT TIME ZONE ${tz})`
    : typeof at === 'string' ? sql`${at}::date::timestamp`
    : sql`(${at.toISOString()}::timestamptz AT TIME ZONE ${tz})`;
  const r = rowsOf<{ d: string }>(await db.execute(sql`SELECT to_char(date_trunc('week', ${expr}), 'YYYY-MM-DD') AS d`));
  return r[0]!.d;
}

async function assertWeekOpen(db: DB | Tx, membershipId: string, tz: string, ...times: (string | Date)[]) {
  for (const t of times) {
    const week = await weekStart(db, tz, new Date(t));
    const [s] = await db.select({ status: timesheets.status }).from(timesheets).where(and(eq(timesheets.membershipId, membershipId), eq(timesheets.periodStart, week))).limit(1);
    if (s?.status === 'approved') throw conflict(`The week of ${week} is approved and locked. An Admin can reopen it.`);
  }
}

/** Owners/Admins have "everyone" scope, so an id from another organization must be refused explicitly. */
async function assertInOrg(db: DB | Tx, orgId: string, memberId: string) {
  const [m] = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.id, memberId), eq(memberships.orgId, orgId))).limit(1);
  if (!m) throw notFound('Member not found');
}

/** True while the week (org time zone) has not finished yet. */
async function weekNotOver(db: DB | Tx, tz: string, week: string) {
  const r = rowsOf<{ open: boolean }>(await db.execute(sql`SELECT ((${week}::date + 7)::timestamp AT TIME ZONE ${tz}) > now() AS open`));
  return !!r[0]?.open;
}

/** You may see your own time; Supervisors see people in their scope; Owners/Admins see everyone. */
async function assertCanView(db: DB | Tx, orgId: string, me: Me, memberId: string) {
  if (memberId === me.id) return;
  await assertInOrg(db, orgId, memberId);
  if (!inScope(await scopeOf(db, orgId, me), memberId)) throw forbidden('You can only see time for people you supervise');
}
/** Reviewing (approve / correct) needs scope and is never allowed on your own time (BR-6). */
async function assertCanReview(db: DB | Tx, orgId: string, me: Me, memberId: string) {
  if (memberId === me.id) throw forbidden('Someone else has to review your own time');
  await assertInOrg(db, orgId, memberId);
  if (!atLeast(me.role, 'supervisor') || !inScope(await scopeOf(db, orgId, me), memberId)) throw forbidden('You can only review time for people you supervise');
}

async function loadEntry(db: DB | Tx, orgId: string, id: string) {
  const [e] = await db.select().from(timeEntries).where(and(eq(timeEntries.id, id), eq(timeEntries.orgId, orgId))).limit(1);
  if (!e) throw notFound('Time entry not found');
  return e;
}

export const timeRoutes = (deps: Deps) => {
  const { db, hub } = deps;
  /** Other devices refresh their timer; presence (Working) updates. */
  const changed = (orgId: string, membershipId: string) => { hub.emit(`user:${membershipId}`, 'timer'); hub.touch(orgId, membershipId); };

  /** The running timer (if any) plus today's finished seconds — everything the top-bar pill needs, in one call. */
  async function timerState(orgId: string, me: Me) {
    const [entry] = await db.select({
      id: timeEntries.id, startedAt: timeEntries.startedAt, promptedAt: timeEntries.promptedAt, assignmentId: timeEntries.assignmentId,
      taskId: tasks.id, number: tasks.number, title: tasks.title, projectKey: projects.key, stageName: pipelineStages.name,
    }).from(timeEntries)
      .innerJoin(tasks, eq(tasks.id, timeEntries.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
      .leftJoin(taskAssignments, eq(taskAssignments.id, timeEntries.assignmentId)).leftJoin(pipelineStages, eq(pipelineStages.id, taskAssignments.stageId))
      .where(and(eq(timeEntries.membershipId, me.id), isNull(timeEntries.endedAt))).limit(1);
    const tz = await orgTz(db, orgId);
    const [today] = rowsOf<{ s: number | string | null }>(await db.execute(sql`
      SELECT coalesce(sum(duration_seconds), 0) AS s FROM time_entries
      WHERE membership_id = ${me.id} AND ended_at IS NOT NULL
        AND started_at >= (date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})`));
    return { serverNow: new Date().toISOString(), entry: entry ?? null, todaySeconds: Number(today?.s ?? 0) };
  }

  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    // ── Timer (FR-5.1 … 5.6) ──
    .get('/timer', async (c) => c.json(await timerState(c.var.member.org.id, c.var.member.membership)))
    .post('/timer/start', validate('json', startTimerSchema), async (c) => {
      const { org, membership } = c.var.member;
      await db.transaction((tx) => startTimer(tx, org.id, membership, c.req.valid('json').assignmentId)).catch(overlapToConflict);
      changed(org.id, membership.id);
      return c.json(await timerState(org.id, membership));
    })
    .post('/timer/pause', async (c) => {
      const { org, membership } = c.var.member;
      await db.transaction((tx) => stopForMember(tx, membership.id, 'pause'));
      changed(org.id, membership.id);
      return c.json(await timerState(org.id, membership));
    })
    /** "Still working?" → yes. Restarts the check-in clock. */
    .post('/timer/checkin', async (c) => {
      const { org, membership } = c.var.member;
      const done = await db.update(timeEntries).set({ promptedAt: null, confirmedAt: sql`now()` })
        .where(and(eq(timeEntries.membershipId, membership.id), isNull(timeEntries.endedAt))).returning({ id: timeEntries.id });
      if (!done.length) throw badRequest('Your timer already stopped. Request the missing time if you kept working.');
      changed(org.id, membership.id);
      return c.json(await timerState(org.id, membership));
    })

    // ── Entries and supervisor corrections (FR-5.7, 5.9) ──
    .get('/entries', validate('query', entriesQuerySchema), async (c) => {
      const { org, membership } = c.var.member;
      const q = c.req.valid('query');
      const memberId = q.memberId ?? membership.id;
      await assertCanView(db, org.id, membership, memberId);
      const rows = await db.select({
        id: timeEntries.id, startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt, durationSeconds: timeEntries.durationSeconds,
        source: timeEntries.source, endReason: timeEntries.endReason, note: timeEntries.note,
        taskId: tasks.id, number: tasks.number, title: tasks.title, projectKey: projects.key,
      }).from(timeEntries).innerJoin(tasks, eq(tasks.id, timeEntries.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(and(eq(timeEntries.orgId, org.id), eq(timeEntries.membershipId, memberId), gte(timeEntries.startedAt, new Date(q.from)), lt(timeEntries.startedAt, new Date(q.to))))
        .orderBy(timeEntries.startedAt).limit(1000);
      return c.json({ entries: rows });
    })
    .patch('/entries/:id', validate('json', editEntrySchema), async (c) => {
      const { org, membership } = c.var.member;
      const body = c.req.valid('json');
      const result = await db.transaction(async (tx) => {
        const e = await loadEntry(tx, org.id, c.req.param('id'));
        await assertCanReview(tx, org.id, membership, e.membershipId);
        if (!e.endedAt) throw badRequest('Stop the timer before correcting this entry');
        const startedAt = body.startedAt ? new Date(body.startedAt) : e.startedAt;
        const endedAt = body.endedAt ? new Date(body.endedAt) : e.endedAt;
        if (endedAt <= startedAt) throw badRequest('End must be after start', { endedAt: 'End must be after start' });
        if (endedAt.getTime() > Date.now()) throw badRequest('Time cannot end in the future', { endedAt: 'Time cannot end in the future' });
        const tz = await orgTz(tx, org.id);
        await assertWeekOpen(tx, e.membershipId, tz, e.startedAt, startedAt);
        const [u] = await tx.update(timeEntries).set({ startedAt, endedAt }).where(eq(timeEntries.id, e.id)).returning({ seconds: timeEntries.durationSeconds });
        await addToTotals(tx, [{ taskId: e.taskId, assignmentId: e.assignmentId, seconds: (u!.seconds ?? 0) - (e.durationSeconds ?? 0) }]);
        await audit(tx, { orgId: org.id, actorId: membership.id, action: 'time.entry_edited', entityType: 'time', entityId: e.id, changes: {
          memberId: e.membershipId, from: { startedAt: e.startedAt, endedAt: e.endedAt }, to: { startedAt, endedAt }, reason: body.reason } });
        return { ok: true, durationSeconds: u!.seconds };
      }).catch(overlapToConflict);
      return c.json(result);
    })
    .delete('/entries/:id', validate('json', deleteEntrySchema), async (c) => {
      const { org, membership } = c.var.member;
      await db.transaction(async (tx) => {
        const e = await loadEntry(tx, org.id, c.req.param('id'));
        await assertCanReview(tx, org.id, membership, e.membershipId);
        if (!e.endedAt) throw badRequest('Stop the timer before removing this entry');
        await assertWeekOpen(tx, e.membershipId, await orgTz(tx, org.id), e.startedAt);
        await tx.update(timeRequests).set({ timeEntryId: null }).where(eq(timeRequests.timeEntryId, e.id));
        await tx.delete(timeEntries).where(eq(timeEntries.id, e.id));
        await addToTotals(tx, [{ taskId: e.taskId, assignmentId: e.assignmentId, seconds: -(e.durationSeconds ?? 0) }]);
        await audit(tx, { orgId: org.id, actorId: membership.id, action: 'time.entry_deleted', entityType: 'time', entityId: e.id, changes: {
          memberId: e.membershipId, taskId: e.taskId, startedAt: e.startedAt, endedAt: e.endedAt, seconds: e.durationSeconds, reason: c.req.valid('json').reason } });
      });
      return c.json({ ok: true });
    })

    // ── Forgotten-time requests (FR-5.8) ──
    .post('/requests', validate('json', createTimeRequestSchema), async (c) => {
      const { org, membership } = c.var.member;
      const body = c.req.valid('json');
      await assertManualAllowed(db, org.id);
      const start = new Date(body.start), end = new Date(body.end);
      if (end.getTime() > Date.now()) throw badRequest('Time cannot end in the future', { end: 'Time cannot end in the future' });
      if (start.getTime() < Date.now() - REQUEST_WINDOW_DAYS * 86_400_000) throw badRequest(`Requests can go back ${REQUEST_WINDOW_DAYS} days at most`, { start: `At most ${REQUEST_WINDOW_DAYS} days ago` });
      if (end.getTime() - start.getTime() > 16 * 3600_000) throw badRequest('Request at most 16 hours at a time', { end: 'At most 16 hours' });
      const [t] = await db.select({ id: tasks.id }).from(tasks)
        .where(and(eq(tasks.id, body.taskId), eq(tasks.orgId, org.id), sql`EXISTS (SELECT 1 FROM ${taskAssignments} WHERE ${taskAssignments.taskId} = ${tasks.id} AND ${taskAssignments.assigneeId} = ${membership.id})`)).limit(1);
      if (!t) throw badRequest('Pick a task you were assigned to', { taskId: 'Pick a task you were assigned to' });
      await assertWeekOpen(db, membership.id, await orgTz(db, org.id), start);
      const [r] = await db.insert(timeRequests).values({ orgId: org.id, membershipId: membership.id, taskId: t.id, requestedStart: start, requestedEnd: end, reason: body.reason }).returning();
      await notify(db, hub, { orgId: org.id, to: await reviewersOf(db, org.id, membership.id), type: 'time_request_new', entityType: 'time_request', entityId: r!.id, actorId: membership.id,
        payload: { kind: 'task_time', start: r!.requestedStart, end: r!.requestedEnd } });
      return c.json({ request: r! }, 201);
    })
    .get('/requests', async (c) => {
      const { org, membership } = c.var.member;
      const rows = await db.select({
        id: timeRequests.id, kind: timeRequests.kind, status: timeRequests.status, requestedStart: timeRequests.requestedStart, requestedEnd: timeRequests.requestedEnd,
        reason: timeRequests.reason, reviewNote: timeRequests.reviewNote, reviewedAt: timeRequests.reviewedAt, createdAt: timeRequests.createdAt,
        taskId: tasks.id, number: tasks.number, title: tasks.title, projectKey: projects.key,
      }).from(timeRequests).leftJoin(tasks, eq(tasks.id, timeRequests.taskId)).leftJoin(projects, eq(projects.id, tasks.projectId))
        .where(and(eq(timeRequests.orgId, org.id), eq(timeRequests.membershipId, membership.id))).orderBy(desc(timeRequests.createdAt)).limit(100);
      return c.json({ requests: rows });
    })
    .delete('/requests/:id', async (c) => {
      const { org, membership } = c.var.member;
      const gone = await db.delete(timeRequests).where(and(eq(timeRequests.id, c.req.param('id')), eq(timeRequests.orgId, org.id),
        eq(timeRequests.membershipId, membership.id), eq(timeRequests.status, 'pending'))).returning({ id: timeRequests.id });
      if (!gone.length) throw notFound('Pending request not found');
      return c.json({ ok: true });
    })
    .post('/requests/:id/decide', validate('json', decideSchema), async (c) => {
      const { org, membership } = c.var.member;
      const { approve, note } = c.req.valid('json');
      const result = await db.transaction(async (tx) => {
        const [r] = await tx.select().from(timeRequests).where(and(eq(timeRequests.id, c.req.param('id')), eq(timeRequests.orgId, org.id))).for('update').limit(1);
        if (!r) throw notFound('Request not found');
        await assertCanReview(tx, org.id, membership, r.membershipId);
        if (r.status !== 'pending') throw conflict(`This request was already ${r.status}`);
        let timeEntryId: string | null = null;
        if (approve && r.kind !== 'task_time') {
          // FR-10.7 attendance correction: same approval rules, applied to the workday instead of a time entry.
          await applyWorkdayCorrection(tx, org.id, r.membershipId, r.requestedStart, r.requestedEnd);
        } else if (approve) {
          await assertWeekOpen(tx, r.membershipId, await orgTz(tx, org.id), r.requestedStart);
          const [a] = await tx.select({ id: taskAssignments.id }).from(taskAssignments)
            .where(and(eq(taskAssignments.taskId, r.taskId!), eq(taskAssignments.assigneeId, r.membershipId))).orderBy(desc(taskAssignments.round), desc(taskAssignments.id)).limit(1);
          const [e] = await tx.insert(timeEntries).values({
            orgId: org.id, membershipId: r.membershipId, taskId: r.taskId!, assignmentId: a?.id ?? null, source: 'manual',
            startedAt: r.requestedStart, endedAt: r.requestedEnd, endReason: 'stop', note: r.reason.slice(0, 280),
          }).returning({ id: timeEntries.id, seconds: timeEntries.durationSeconds });
          await addToTotals(tx, [{ taskId: r.taskId!, assignmentId: a?.id ?? null, seconds: e!.seconds ?? 0 }]);
          timeEntryId = e!.id;
        }
        await tx.update(timeRequests).set({ status: approve ? 'approved' : 'rejected', reviewedBy: membership.id, reviewedAt: new Date(), reviewNote: note ?? null, timeEntryId })
          .where(eq(timeRequests.id, r.id));
        await audit(tx, { orgId: org.id, actorId: membership.id, action: approve ? 'time.request_approved' : 'time.request_rejected', entityType: 'time', entityId: r.id,
          changes: { kind: r.kind, memberId: r.membershipId, start: r.requestedStart, end: r.requestedEnd, note } });
        await notify(tx, hub, { orgId: org.id, to: [r.membershipId], type: 'time_request_reviewed', entityType: 'time_request', entityId: r.id, actorId: membership.id,
          payload: { kind: r.kind, status: approve ? 'approved' : 'rejected', start: r.requestedStart, end: r.requestedEnd, ...(note ? { note } : {}) } });
        return { status: approve ? 'approved' : 'rejected', timeEntryId };
      }).catch(overlapToConflict);
      return c.json(result);
    })

    // ── Weekly timesheets (FR-5.10) ──
    .get('/timesheet', validate('query', weekQuerySchema), async (c) => {
      const { org, membership } = c.var.member;
      const q = c.req.valid('query');
      const memberId = q.memberId ?? membership.id;
      await assertCanView(db, org.id, membership, memberId);
      const tz = await orgTz(db, org.id);
      const week = await weekStart(db, tz, q.week ?? null);
      // One grouped query: seconds per task per day (entries count on the day they started; a running one counts up to now).
      const rows = rowsOf<{ task_id: string; number: number; title: string; project_key: string; day: number; seconds: number | string }>(await db.execute(sql`
        SELECT e.task_id, t.number, t.title, p.key AS project_key,
               ((e.started_at AT TIME ZONE ${tz})::date - ${week}::date) AS day,
               sum(extract(epoch FROM (coalesce(e.ended_at, now()) - e.started_at)))::int AS seconds
        FROM time_entries e JOIN tasks t ON t.id = e.task_id JOIN projects p ON p.id = t.project_id
        WHERE e.membership_id = ${memberId} AND e.org_id = ${org.id}
          AND e.started_at >= (${week}::date::timestamp AT TIME ZONE ${tz})
          AND e.started_at <  ((${week}::date + 7)::timestamp AT TIME ZONE ${tz})
        GROUP BY e.task_id, t.number, t.title, p.key, day
        ORDER BY p.key, t.number`));
      const byTask = new Map<string, { taskId: string; label: string; title: string; days: number[]; total: number }>();
      for (const r of rows) {
        const row = byTask.get(r.task_id) ?? { taskId: r.task_id, label: `${r.project_key}-${r.number}`, title: r.title, days: [0, 0, 0, 0, 0, 0, 0], total: 0 };
        const s = Number(r.seconds);
        row.days[Number(r.day)] = (row.days[Number(r.day)] ?? 0) + s;
        row.total += s;
        byTask.set(r.task_id, row);
      }
      const tasksRows = [...byTask.values()];
      const days = [0, 1, 2, 3, 4, 5, 6].map((i) => tasksRows.reduce((sum, t) => sum + (t.days[i] ?? 0), 0));
      const [sheet] = await db.select({ status: timesheets.status, submittedAt: timesheets.submittedAt, reviewedAt: timesheets.reviewedAt, reviewNote: timesheets.reviewNote })
        .from(timesheets).where(and(eq(timesheets.orgId, org.id), eq(timesheets.membershipId, memberId), eq(timesheets.periodStart, week))).limit(1);
      return c.json({ week, timezone: tz, memberId, status: sheet?.status ?? 'open', submittedAt: sheet?.submittedAt ?? null, reviewedAt: sheet?.reviewedAt ?? null,
        reviewNote: sheet?.reviewNote ?? null, tasks: tasksRows, days, total: days.reduce((a, b) => a + b, 0), canReview: memberId !== membership.id && atLeast(membership.role, 'supervisor') });
    })
    .post('/timesheet/submit', validate('json', submitWeekSchema), async (c) => {
      const { org, membership } = c.var.member;
      const tz = await orgTz(db, org.id);
      const week = await weekStart(db, tz, c.req.valid('json').week);
      if (week > await weekStart(db, tz, null)) throw badRequest('This week has not started yet');
      const [s] = await db.select().from(timesheets).where(and(eq(timesheets.membershipId, membership.id), eq(timesheets.periodStart, week))).limit(1);
      if (s?.status === 'submitted' || s?.status === 'approved') throw conflict(`This week is already ${s.status}`);
      const [sheet] = await db.insert(timesheets).values({ orgId: org.id, membershipId: membership.id, periodStart: week, status: 'submitted', submittedAt: new Date() })
        .onConflictDoUpdate({ target: [timesheets.membershipId, timesheets.periodStart], set: { status: 'submitted', submittedAt: new Date(), reviewedBy: null, reviewedAt: null, reviewNote: null } })
        .returning({ id: timesheets.id });
      await notify(db, hub, { orgId: org.id, to: await reviewersOf(db, org.id, membership.id), type: 'timesheet_submitted', entityType: 'timesheet', entityId: sheet!.id, actorId: membership.id, payload: { week } });
      return c.json({ week, status: 'submitted' });
    })
    .post('/timesheet/decide', validate('json', decideWeekSchema), async (c) => {
      const { org, membership } = c.var.member;
      const { memberId, approve, note } = c.req.valid('json');
      await assertCanReview(db, org.id, membership, memberId);
      const tz = await orgTz(db, org.id);
      const week = await weekStart(db, tz, c.req.valid('json').week);
      // BR-18: an approved week is locked; approving one that is still running would let new timers change it.
      if (approve && await weekNotOver(db, tz, week)) throw conflict('This week is still running. Approve it after it ends (Sunday night); you can reject it now.');
      const status = approve ? 'approved' as const : 'rejected' as const;
      const done = await db.update(timesheets).set({ status, reviewedBy: membership.id, reviewedAt: new Date(), reviewNote: note ?? null })
        .where(and(eq(timesheets.orgId, org.id), eq(timesheets.membershipId, memberId), eq(timesheets.periodStart, week), eq(timesheets.status, 'submitted'))).returning({ id: timesheets.id });
      if (!done.length) throw conflict('This week has not been submitted');
      await audit(db, { orgId: org.id, actorId: membership.id, action: `time.week_${status}`, entityType: 'time', entityId: done[0]!.id, changes: { memberId, week, note } });
      await notify(db, hub, { orgId: org.id, to: [memberId], type: 'timesheet_reviewed', entityType: 'timesheet', entityId: done[0]!.id, actorId: membership.id, payload: { week, status, ...(note ? { note } : {}) } });
      return c.json({ week, status });
    })
    .post('/timesheet/reopen', validate('json', reopenWeekSchema), async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'admin')) throw forbidden('Only Owners and Admins can reopen an approved week');
      const { memberId, reason } = c.req.valid('json');
      const week = await weekStart(db, await orgTz(db, org.id), c.req.valid('json').week);
      const done = await db.update(timesheets).set({ status: 'open', reviewedBy: null, reviewedAt: null, reviewNote: null, submittedAt: null })
        .where(and(eq(timesheets.orgId, org.id), eq(timesheets.membershipId, memberId), eq(timesheets.periodStart, week))).returning({ id: timesheets.id });
      if (!done.length) throw notFound('Timesheet not found');
      await audit(db, { orgId: org.id, actorId: membership.id, action: 'time.week_reopened', entityType: 'time', entityId: done[0]!.id, changes: { memberId, week, reason } });
      return c.json({ week, status: 'open' });
    })

    // ── What is waiting on me as a reviewer ──
    .get('/approvals', async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'supervisor')) return c.json({ requests: [], timesheets: [] });
      const scope = await scopeOf(db, org.id, membership);
      if (scope && !scope.size) return c.json({ requests: [], timesheets: [] });
      const who = scope ? inArray(memberships.id, [...scope]) : sql`${memberships.id} <> ${membership.id}`;
      const [requests, sheets] = await Promise.all([
        db.select({
          id: timeRequests.id, kind: timeRequests.kind, memberId: memberships.id, memberName: users.fullName, requestedStart: timeRequests.requestedStart, requestedEnd: timeRequests.requestedEnd,
          reason: timeRequests.reason, createdAt: timeRequests.createdAt, taskId: tasks.id, number: tasks.number, title: tasks.title, projectKey: projects.key,
        }).from(timeRequests).innerJoin(memberships, eq(memberships.id, timeRequests.membershipId)).innerJoin(users, eq(users.id, memberships.userId))
          .leftJoin(tasks, eq(tasks.id, timeRequests.taskId)).leftJoin(projects, eq(projects.id, tasks.projectId))
          .where(and(eq(timeRequests.orgId, org.id), eq(timeRequests.status, 'pending'), who)).orderBy(timeRequests.createdAt).limit(200),
        db.select({ id: timesheets.id, memberId: memberships.id, memberName: users.fullName, week: timesheets.periodStart, submittedAt: timesheets.submittedAt })
          .from(timesheets).innerJoin(memberships, eq(memberships.id, timesheets.membershipId)).innerJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(timesheets.orgId, org.id), eq(timesheets.status, 'submitted'), who)).orderBy(timesheets.periodStart).limit(200),
      ]);
      return c.json({ requests, timesheets: sheets });
    });
};

