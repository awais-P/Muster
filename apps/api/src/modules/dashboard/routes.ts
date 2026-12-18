// /o/:slug/dashboard — Module 7 (v1): live board, member page, pipeline overview and alerts for Supervisors and Admins.
// Every query is grouped and bounded by scope; nothing re-sums raw history beyond "today" or "this week".
import { and, asc, desc, eq, exists, gte, inArray, isNull, lt, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { Hono, type MiddlewareHandler } from 'hono';
import { atLeast } from '@muster/shared';
import type { AppEnv, Deps, MemberCtx } from '../../context';
import type { DB } from '../../db/client';
import {
  bugReports, workSessions, memberships, organizations, pipelineStages, projects, taskAssignments, tasks, taskTransitions, teamMembers, teams, timeEntries, users,
} from '../../db/schema';
import { audit } from '../../lib/audit';
import { notFound } from '../../lib/errors';
import { rowsOf } from '../../lib/sql';
import { requireAuth, requireMember } from '../../middleware/auth';
import { scopeOf } from '../members/scope';
import { stagesOf } from '../projects/pipelines';
import { partsIn, addDays, isoWeekday } from '../../lib/tz';
import { attendanceReport, isWorkday, orgHours } from '../attendance/service';
import { instantOf } from '../../lib/tz';
import { presenceOf } from '../presence/service';
import { OPEN_BUG_STATUSES } from '../tasks/engine';

type Me = MemberCtx['membership'];
const CLOSED_TASK = ['done', 'cancelled'] as const;
const OPEN_ASSIGNMENT = ['pending', 'in_progress'] as const;

/** FR-7.6: Supervisors, Admins and the Owner only. Anyone else gets "not found", and the attempt is logged. */
const supervisorsOnly = (deps: Deps): MiddlewareHandler<AppEnv> => async (c, next) => {
  const { org, membership } = c.var.member;
  if (!atLeast(membership.role, 'supervisor')) {
    await audit(deps.db, { orgId: org.id, actorId: membership.id, action: 'dashboard.denied', entityType: 'member', entityId: membership.id, changes: { path: c.req.path } });
    throw notFound();
  }
  await next();
};

/** People on my board: my scope for Supervisors, every active member for Admins (never myself). */
async function boardPeople(db: DB, orgId: string, me: Me) {
  const scope = await scopeOf(db, orgId, me);
  if (scope && !scope.size) return [];
  return db.select({ id: memberships.id, name: users.fullName, jobTitle: memberships.jobTitle, role: memberships.role, joinedAt: memberships.joinedAt })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.status, 'active'), scope ? inArray(memberships.id, [...scope]) : ne(memberships.id, me.id)))
    .orderBy(asc(users.fullName)).limit(1000);
}

/** Projects I oversee (same rule as canManageProject): all for Admins; for Supervisors, teamless, created by me, or my team's. */
function overseenProjects(me: Me): SQL | undefined {
  if (atLeast(me.role, 'admin')) return undefined;
  return or(isNull(projects.teamId), eq(projects.createdBy, me.id),
    exists(sql`(SELECT 1 FROM ${teams} WHERE ${teams.id} = ${projects.teamId} AND ${teams.leadId} = ${me.id})`));
}

async function orgSettings(db: DB, orgId: string) {
  const [o] = await db.select({ tz: organizations.timezone, workDays: organizations.workDays, maxTimerHours: organizations.maxTimerHours })
    .from(organizations).where(eq(organizations.id, orgId)).limit(1);
  return o!;
}

/** Whole working days between `from` and now, counted in the org's time zone (the start day itself does not count). */
export function workingDaysSince(from: Date, now: Date, tz: string, workDays: number[]) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const start = Date.parse(`${ymd.format(from)}T00:00:00Z`), end = Date.parse(`${ymd.format(now)}T00:00:00Z`);
  let n = 0;
  for (let t = start + 86_400_000, i = 0; t <= end && i < 400; t += 86_400_000, i++) {
    const iso = new Date(t).getUTCDay() || 7; // ISO weekday 1..7
    if (workDays.includes(iso)) n++;
  }
  return n;
}

export const dashboardRoutes = (deps: Deps) => {
  const { db, hub } = deps;

  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps), supervisorsOnly(deps))

    /** FR-7.1 live board: one row per person — running timer, today's time, open work, open bugs. Polled every 15 s (sockets come with Module 9). */
    .get('/board', async (c) => {
      const { org, membership } = c.var.member;
      const people = await boardPeople(db, org.id, membership);
      const ids = people.map((p) => p.id);
      if (!ids.length) return c.json({ serverNow: new Date().toISOString(), members: [] });
      const { tz } = await orgSettings(db, org.id);
      const dayStart = sql`(date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})`;
      const localToday = partsIn(new Date(), tz).date;
      const [teamRows, running, today, open, bugs, presence, workdays] = await Promise.all([
        db.select({ m: teamMembers.membershipId, t: teamMembers.teamId }).from(teamMembers).where(inArray(teamMembers.membershipId, ids)),
        db.select({
          m: timeEntries.membershipId, startedAt: timeEntries.startedAt, promptedAt: timeEntries.promptedAt,
          taskId: tasks.id, number: tasks.number, title: tasks.title, projectKey: projects.key, stageName: pipelineStages.name, stageColor: pipelineStages.color,
        }).from(timeEntries).innerJoin(tasks, eq(tasks.id, timeEntries.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
          .leftJoin(taskAssignments, eq(taskAssignments.id, timeEntries.assignmentId)).leftJoin(pipelineStages, eq(pipelineStages.id, taskAssignments.stageId))
          .where(and(inArray(timeEntries.membershipId, ids), isNull(timeEntries.endedAt))),
        db.select({ m: timeEntries.membershipId, s: sql<number>`coalesce(sum(${timeEntries.durationSeconds}), 0)::int`, last: sql<string | null>`max(${timeEntries.endedAt})` })
          .from(timeEntries).where(and(inArray(timeEntries.membershipId, ids), sql`${timeEntries.endedAt} IS NOT NULL`, gte(timeEntries.startedAt, dayStart)))
          .groupBy(timeEntries.membershipId),
        db.select({ m: taskAssignments.assigneeId, n: sql<number>`count(*)::int` }).from(taskAssignments)
          .innerJoin(tasks, and(eq(tasks.id, taskAssignments.taskId), eq(tasks.currentStageId, taskAssignments.stageId)))
          .where(and(inArray(taskAssignments.assigneeId, ids), inArray(taskAssignments.status, [...OPEN_ASSIGNMENT]), notInArray(tasks.status, [...CLOSED_TASK])))
          .groupBy(taskAssignments.assigneeId),
        db.select({ m: bugReports.assignedTo, n: sql<number>`count(*)::int` }).from(bugReports)
          .where(and(inArray(bugReports.assignedTo, ids), inArray(bugReports.status, [...OPEN_BUG_STATUSES]))).groupBy(bugReports.assignedTo),
        presenceOf(db, hub, org.id, ids),
        db.select({ m: workSessions.membershipId, clockInAt: workSessions.clockInAt, clockOutAt: workSessions.clockOutAt, lateMinutes: workSessions.lateMinutes })
          .from(workSessions).where(and(inArray(workSessions.membershipId, ids), eq(workSessions.workDate, localToday))),
      ]);
      const by = <T extends { m: string | null }>(rows: T[]) => new Map(rows.map((r) => [r.m, r]));
      const run = by(running), day = by(today), work = by(open), bug = by(bugs), wd = by(workdays);
      const pres = new Map(presence.map((p) => [p.id, p]));
      const teamIds = new Map<string, string[]>();
      for (const r of teamRows) teamIds.set(r.m, [...(teamIds.get(r.m) ?? []), r.t]);
      const members = people.map((p) => {
        const r = run.get(p.id);
        return {
          ...p, teamIds: teamIds.get(p.id) ?? [],
          running: r ? { startedAt: r.startedAt, promptedAt: r.promptedAt, taskId: r.taskId, number: r.number, title: r.title, projectKey: r.projectKey, stageName: r.stageName, stageColor: r.stageColor } : null,
          todaySeconds: day.get(p.id)?.s ?? 0, lastStoppedAt: day.get(p.id)?.last ?? null,
          openAssignments: work.get(p.id)?.n ?? 0, openBugs: bug.get(p.id)?.n ?? 0,
          presence: pres.get(p.id)?.state ?? 'offline', statusText: pres.get(p.id)?.statusText ?? null, lastSeenAt: pres.get(p.id)?.lastSeenAt ?? null,
          workday: wd.get(p.id) ? { clockInAt: wd.get(p.id)!.clockInAt, clockOutAt: wd.get(p.id)!.clockOutAt, lateMinutes: wd.get(p.id)!.lateMinutes } : null,
        };
      });
      return c.json({ serverNow: new Date().toISOString(), members });
    })

    /** FR-7.3 pipeline overview + FR-7.5 alerts (stuck, overdue, timers needing attention). */
    .get('/overview', async (c) => {
      const { org, membership } = c.var.member;
      const settings = await orgSettings(db, org.id);
      const visible = and(eq(projects.orgId, org.id), eq(projects.status, 'active'), overseenProjects(membership));
      const projectRows = await db.select({ id: projects.id, key: projects.key, name: projects.name, pipelineId: projects.pipelineId, stuckAfterDays: projects.stuckAfterDays })
        .from(projects).where(visible).orderBy(asc(projects.key)).limit(200);
      const pids = projectRows.map((p) => p.id);
      const taskCols = {
        id: tasks.id, number: tasks.number, title: tasks.title, status: tasks.status, dueAt: tasks.dueAt, stageEnteredAt: tasks.stageEnteredAt,
        projectKey: projects.key, stuckAfterDays: projects.stuckAfterDays, stageName: pipelineStages.name, stageColor: pipelineStages.color,
      };
      const openTask = and(inArray(tasks.projectId, pids.length ? pids : ['00000000-0000-0000-0000-000000000000']), notInArray(tasks.status, [...CLOSED_TASK]));
      const [stages, counts, stuckCandidates, overdue, people] = await Promise.all([
        stagesOf(db, [...new Set(projectRows.map((p) => p.pipelineId))]),
        db.select({ projectId: tasks.projectId, stageId: tasks.currentStageId, n: sql<number>`count(*)::int`, blocked: sql<number>`count(*) FILTER (WHERE ${tasks.status} = 'blocked')::int` })
          .from(tasks).where(openTask).groupBy(tasks.projectId, tasks.currentStageId),
        // Calendar days are an upper bound for working days, so this pre-filter never drops a stuck task.
        db.select(taskCols).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).innerJoin(pipelineStages, eq(pipelineStages.id, tasks.currentStageId))
          .where(and(openTask, sql`${tasks.stageEnteredAt} < now() - make_interval(days => ${projects.stuckAfterDays})`))
          .orderBy(asc(tasks.stageEnteredAt)).limit(300),
        db.select(taskCols).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).innerJoin(pipelineStages, eq(pipelineStages.id, tasks.currentStageId))
          .where(and(openTask, lt(tasks.dueAt, new Date()))).orderBy(asc(tasks.dueAt)).limit(200),
        boardPeople(db, org.id, membership),
      ]);
      const now = new Date();
      const stuck = stuckCandidates
        .map((t) => ({ ...t, daysInStage: workingDaysSince(t.stageEnteredAt, now, settings.tz, settings.workDays) }))
        .filter((t) => t.daysInStage >= t.stuckAfterDays);

      // Timers worth a look: unanswered "Still working?" or within 2 hours of the automatic stop.
      const ids = people.map((p) => p.id);
      const names = new Map(people.map((p) => [p.id, p.name]));
      const timers = ids.length ? await db.select({ m: timeEntries.membershipId, startedAt: timeEntries.startedAt, promptedAt: timeEntries.promptedAt, taskId: tasks.id, number: tasks.number, projectKey: projects.key })
        .from(timeEntries).innerJoin(tasks, eq(tasks.id, timeEntries.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(and(inArray(timeEntries.membershipId, ids), isNull(timeEntries.endedAt),
          or(sql`${timeEntries.promptedAt} IS NOT NULL`, sql`${timeEntries.startedAt} < now() - make_interval(hours => ${Math.max(1, settings.maxTimerHours - 2)})`))) : [];

      // FR-7.5 late clock-ins today.
      const late = ids.length ? await db.select({ m: workSessions.membershipId, clockInAt: workSessions.clockInAt, lateMinutes: workSessions.lateMinutes })
        .from(workSessions).where(and(inArray(workSessions.membershipId, ids), eq(workSessions.workDate, partsIn(now, settings.tz).date), sql`${workSessions.lateMinutes} > 0`))
        .orderBy(desc(workSessions.lateMinutes)).limit(100) : [];

      // … and people with no clock-in at all once the late threshold has passed on a working day.
      const h = await orgHours(db, org.id);
      const today = partsIn(now, h.tz).date;
      const due = ids.length > 0 && today >= h.since && now.getTime() > instantOf(today, h.workStart, h.tz).getTime() + h.grace * 60_000 && await isWorkday(db, org.id, today, h);
      const inToday = due ? new Set((await db.select({ m: workSessions.membershipId }).from(workSessions)
        .where(and(inArray(workSessions.membershipId, ids), eq(workSessions.workDate, today)))).map((r) => r.m)) : null;
      const notClockedIn = inToday ? people.filter((p) => !inToday.has(p.id) && partsIn(p.joinedAt, h.tz).date < today).slice(0, 100).map((p) => ({ m: p.id, memberName: p.name })) : [];

      const countMap = new Map(counts.map((r) => [`${r.projectId}:${r.stageId}`, r]));
      return c.json({
        projects: projectRows.map((p) => {
          const ps = stages.filter((s) => s.pipelineId === p.pipelineId && s.kind !== 'done');
          return {
            id: p.id, key: p.key, name: p.name, stuckAfterDays: p.stuckAfterDays,
            stages: ps.map((s) => ({ id: s.id, name: s.name, color: s.color, count: countMap.get(`${p.id}:${s.id}`)?.n ?? 0, blocked: countMap.get(`${p.id}:${s.id}`)?.blocked ?? 0 })),
            open: counts.filter((r) => r.projectId === p.id).reduce((a, r) => a + r.n, 0),
            stuck: stuck.filter((t) => t.projectKey === p.key).length,
            overdue: overdue.filter((t) => t.projectKey === p.key).length,
          };
        }),
        stuck, overdue,
        timers: timers.map((t) => ({ ...t, memberName: names.get(t.m) ?? '' })),
        late: late.map((l) => ({ ...l, memberName: names.get(l.m) ?? '' })),
        notClockedIn,
      });
    })

    /** FR-7.2 member page: open work by stage, this week's time, bugs from their work, send-backs. Scope only. */
    .get('/members/:id', async (c) => {
      const { org, membership } = c.var.member;
      const id = c.req.param('id');
      const scope = await scopeOf(db, org.id, membership);
      if (id === membership.id || (scope && !scope.has(id))) throw notFound('Member not found');
      const [person] = await db.select({ id: memberships.id, name: users.fullName, email: users.email, jobTitle: memberships.jobTitle, role: memberships.role, status: memberships.status, reportsToId: memberships.reportsToId, joinedAt: memberships.joinedAt })
        .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.id, id), eq(memberships.orgId, org.id))).limit(1);
      if (!person) throw notFound('Member not found');
      const { tz } = await orgSettings(db, org.id);
      const [assignments, week, bugs, sendBacks, running] = await Promise.all([
        db.select({ assignmentId: taskAssignments.id, status: taskAssignments.status, trackedSeconds: taskAssignments.trackedSeconds,
          taskId: tasks.id, number: tasks.number, title: tasks.title, priority: tasks.priority, dueAt: tasks.dueAt, taskStatus: tasks.status,
          projectKey: projects.key, stageName: pipelineStages.name, stageColor: pipelineStages.color, stagePosition: pipelineStages.position })
          .from(taskAssignments).innerJoin(tasks, and(eq(tasks.id, taskAssignments.taskId), eq(tasks.currentStageId, taskAssignments.stageId)))
          .innerJoin(projects, eq(projects.id, tasks.projectId)).innerJoin(pipelineStages, eq(pipelineStages.id, tasks.currentStageId))
          .where(and(eq(taskAssignments.assigneeId, id), inArray(taskAssignments.status, [...OPEN_ASSIGNMENT]), notInArray(tasks.status, [...CLOSED_TASK])))
          .orderBy(asc(pipelineStages.position), desc(tasks.updatedAt)).limit(200),
        db.execute(sql`
          SELECT ((started_at AT TIME ZONE ${tz})::date - date_trunc('week', now() AT TIME ZONE ${tz})::date) AS day,
                 sum(extract(epoch FROM (coalesce(ended_at, now()) - started_at)))::int AS seconds
          FROM time_entries
          WHERE membership_id = ${id} AND started_at >= (date_trunc('week', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})
          GROUP BY day`),
        db.select({ id: bugReports.id, number: bugReports.number, title: bugReports.title, severity: bugReports.severity, status: bugReports.status,
          attribution: bugReports.attribution, responsibleId: bugReports.responsibleId, createdAt: bugReports.createdAt, taskNumber: tasks.number, projectKey: projects.key })
          .from(bugReports).innerJoin(tasks, eq(tasks.id, bugReports.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(and(eq(bugReports.orgId, org.id), or(eq(bugReports.responsibleId, id), and(eq(bugReports.assignedTo, id), inArray(bugReports.status, [...OPEN_BUG_STATUSES])))))
          .orderBy(desc(bugReports.createdAt)).limit(50),
        // Send-backs of their work: the task returned to a stage they had worked on.
        db.selectDistinctOn([taskTransitions.id], { id: taskTransitions.id, reason: taskTransitions.reason, createdAt: taskTransitions.createdAt,
          taskId: tasks.id, number: tasks.number, title: tasks.title, projectKey: projects.key, actorName: users.fullName })
          .from(taskTransitions).innerJoin(tasks, eq(tasks.id, taskTransitions.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
          .innerJoin(taskAssignments, and(eq(taskAssignments.taskId, taskTransitions.taskId), eq(taskAssignments.stageId, taskTransitions.toStageId), eq(taskAssignments.assigneeId, id)))
          .leftJoin(memberships, eq(memberships.id, taskTransitions.actorId)).leftJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(tasks.orgId, org.id), eq(taskTransitions.kind, 'send_back'), gte(taskTransitions.createdAt, sql`now() - interval '30 days'`)))
          .orderBy(desc(taskTransitions.id)).limit(30),
        db.select({ startedAt: timeEntries.startedAt, taskId: tasks.id, number: tasks.number, title: tasks.title, projectKey: projects.key })
          .from(timeEntries).innerJoin(tasks, eq(tasks.id, timeEntries.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(and(eq(timeEntries.membershipId, id), isNull(timeEntries.endedAt))).limit(1),
      ]);
      const days = [0, 0, 0, 0, 0, 0, 0];
      for (const r of rowsOf<{ day: number; seconds: number }>(week)) if (r.day >= 0 && r.day < 7) days[r.day] = Number(r.seconds);
      // Only bugs attributed to this person count; bugs they are merely fixing do not.
      const theirs = bugs.filter((b) => b.responsibleId === id);
      const bugSummary = {
        confirmed: theirs.filter((b) => b.attribution === 'confirmed').length,
        pending: theirs.filter((b) => b.attribution === 'pending' || b.attribution === 'disputed').length,
      };
      const today = partsIn(new Date(), tz).date;
      const monday = addDays(today, 1 - isoWeekday(today));
      const att = await attendanceReport(db, org.id, [{ id: person.id, name: person.name, joinedAt: person.joinedAt }], monday, addDays(monday, 6));
      const attendance = { days: att.members[0]!.days.map((d) => ({ date: d.date, status: d.status, clockInAt: d.clockInAt, clockOutAt: d.clockOutAt, lateMinutes: d.lateMinutes })), totals: att.members[0]!.totals };
      return c.json({ member: person, running: running[0] ?? null, assignments, week: { days, total: days.reduce((a, b) => a + b, 0) }, bugs, bugSummary, sendBacks, attendance });
    });
};
