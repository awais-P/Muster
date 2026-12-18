// Module 10 — workday roll call. Times come from the server clock; dates are in the organization's time zone.
// Absences are never stored: a working day with no workday and no holiday is reported as absent (spec §3.6.3),
// so editing the holiday calendar corrects past reports automatically (FR-10.9).
import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { DAY_END_AFTER_HOURS, type DayStatus } from '@muster/shared';
import type { DB, Tx } from '../../db/client';
import { holidays, organizations, roomAttendance, timeEntries, workBreaks, workSessions } from '../../db/schema';
import { conflict } from '../../lib/errors';
import { datesBetween, instantOf, isoWeekday, partsIn } from '../../lib/tz';
import type { Hub } from '../../realtime/hub';
import { closeVisits } from '../rooms/routes';
import { stopEntries } from '../time/service';

export type Hours = { tz: string; workDays: number[]; workStart: string; workEnd: string; grace: number; since: string };

export async function orgHours(db: DB | Tx, orgId: string): Promise<Hours> {
  const [o] = await db.select({ tz: organizations.timezone, workDays: organizations.workDays, workStart: organizations.workStart, workEnd: organizations.workEnd, grace: organizations.lateAfterMinutes, since: organizations.attendanceSince })
    .from(organizations).where(eq(organizations.id, orgId)).limit(1);
  return { ...o!, workStart: o!.workStart.slice(0, 5), workEnd: o!.workEnd.slice(0, 5) };
}

async function holidayOn(db: DB | Tx, orgId: string, date: string) {
  const [h] = await db.select({ name: holidays.name }).from(holidays).where(and(eq(holidays.orgId, orgId), eq(holidays.holidayDate, date))).limit(1);
  return h?.name ?? null;
}
export async function isWorkday(db: DB | Tx, orgId: string, date: string, h: Hours) {
  return h.workDays.includes(isoWeekday(date)) && !(await holidayOn(db, orgId, date));
}

/** FR-10.2: late = max(0, clock-in − (work_start + grace)); early leave = max(0, work_end − clock-out). Only on working days. */
export const lateMinutesFor = (at: Date, date: string, h: Hours, workday: boolean) =>
  workday ? Math.max(0, Math.floor((at.getTime() - instantOf(date, h.workStart, h.tz).getTime()) / 60_000) - h.grace) : 0;
export const earlyMinutesFor = (at: Date, date: string, h: Hours, workday: boolean) =>
  workday ? Math.max(0, Math.floor((instantOf(date, h.workEnd, h.tz).getTime() - at.getTime()) / 60_000)) : 0;

/** FR-10.1: one workday per person per date, one open at a time (the database enforces both). */
export async function clockIn(tx: Tx, orgId: string, membershipId: string) {
  const h = await orgHours(tx, orgId);
  const now = new Date();
  const date = partsIn(now, h.tz).date;
  const [open] = await tx.select({ id: workSessions.id }).from(workSessions).where(and(eq(workSessions.membershipId, membershipId), isNull(workSessions.clockOutAt))).limit(1);
  if (open) throw conflict('You are already clocked in');
  const [done] = await tx.select({ id: workSessions.id }).from(workSessions).where(and(eq(workSessions.membershipId, membershipId), eq(workSessions.workDate, date))).limit(1);
  if (done) throw conflict('You already clocked out today. Ask for a correction if that was a mistake.');
  const late = lateMinutesFor(now, date, h, await isWorkday(tx, orgId, date, h));
  const [s] = await tx.insert(workSessions).values({ orgId, membershipId, workDate: date, clockInAt: sql`now()`, lateMinutes: late }).returning();
  return s!;
}

/** Ends the open break (if any) at `at`. */
const endBreak = (tx: DB | Tx, sessionId: string, at = sql`now()`) =>
  tx.update(workBreaks).set({ endedAt: sql`greatest(${at}, ${workBreaks.startedAt})` }).where(and(eq(workBreaks.workSessionId, sessionId), isNull(workBreaks.endedAt)));

/** Clocking out also stops a running timer and leaves the room — the working day is over. */
export async function clockOut(tx: Tx, orgId: string, membershipId: string, reason: 'manual' | 'supervisor' = 'manual') {
  const [s] = await tx.select().from(workSessions).where(and(eq(workSessions.membershipId, membershipId), isNull(workSessions.clockOutAt))).for('update').limit(1);
  if (!s) throw conflict('You are not clocked in');
  const h = await orgHours(tx, orgId);
  const now = new Date();
  const early = earlyMinutesFor(now, s.workDate, h, await isWorkday(tx, orgId, s.workDate, h));
  await endBreak(tx, s.id);
  const [out] = await tx.update(workSessions).set({ clockOutAt: sql`greatest(now(), ${workSessions.clockInAt})`, clockOutReason: reason, earlyLeaveMinutes: early })
    .where(eq(workSessions.id, s.id)).returning();
  const timers = await stopEntries(tx, eq(timeEntries.membershipId, membershipId), 'stop');
  const visits = await closeVisits(tx, eq(roomAttendance.membershipId, membershipId), reason === 'manual' ? 'left' : 'removed');
  return { session: out!, stoppedTimer: timers.length > 0, leftRoomId: visits[0]?.roomId ?? null };
}

/** Suspension or removal (FR-2.7): close the open workday as a supervisor clock-out, the timer and any room visit. */
export async function endWorkdayFor(tx: Tx, orgId: string, membershipId: string) {
  const [open] = await tx.select({ id: workSessions.id }).from(workSessions).where(and(eq(workSessions.membershipId, membershipId), isNull(workSessions.clockOutAt))).limit(1);
  if (open) return clockOut(tx, orgId, membershipId, 'supervisor');
  await closeVisits(tx, eq(roomAttendance.membershipId, membershipId), 'removed');
  return null;
}

export async function startBreak(tx: Tx, membershipId: string, reason?: string) {
  const [s] = await tx.select({ id: workSessions.id }).from(workSessions).where(and(eq(workSessions.membershipId, membershipId), isNull(workSessions.clockOutAt))).for('update').limit(1);
  if (!s) throw conflict('Clock in first');
  const [open] = await tx.select({ id: workBreaks.id }).from(workBreaks).where(and(eq(workBreaks.workSessionId, s.id), isNull(workBreaks.endedAt))).limit(1);
  if (open) throw conflict('You are already on a break');
  await tx.insert(workBreaks).values({ workSessionId: s.id, reason: reason ?? null });
  // A break pauses the timer, too.
  return stopEntries(tx, eq(timeEntries.membershipId, membershipId), 'pause');
}
export async function stopBreak(tx: Tx, membershipId: string) {
  const [s] = await tx.select({ id: workSessions.id }).from(workSessions).where(and(eq(workSessions.membershipId, membershipId), isNull(workSessions.clockOutAt))).limit(1);
  if (!s) throw conflict('Clock in first');
  const ended = await tx.update(workBreaks).set({ endedAt: sql`greatest(now(), ${workBreaks.startedAt})` })
    .where(and(eq(workBreaks.workSessionId, s.id), isNull(workBreaks.endedAt))).returning({ id: workBreaks.id });
  if (!ended.length) throw conflict('You are not on a break');
}

/**
 * FR-10.3 day-end job (every minute): a workday still open 4 hours after work_end (or 4 hours after a late
 * clock-in) is closed at that cut-off and flagged for review; its timer stops (day_end) and its room visit ends.
 */
export async function runDayEnd(db: DB, hub?: Hub, now: Date = new Date()) {
  const open = await db.select({ id: workSessions.id, m: workSessions.membershipId, orgId: workSessions.orgId, workDate: workSessions.workDate, clockInAt: workSessions.clockInAt, tz: organizations.timezone, workEnd: organizations.workEnd })
    .from(workSessions).innerJoin(organizations, eq(organizations.id, workSessions.orgId)).where(isNull(workSessions.clockOutAt)).limit(5000);
  const hours = DAY_END_AFTER_HOURS * 3600_000;
  const due = open.map((s) => ({ ...s, cutoff: new Date(Math.max(instantOf(s.workDate, s.workEnd, s.tz).getTime(), s.clockInAt.getTime()) + hours) })).filter((s) => s.cutoff <= now);
  for (const s of due) {
    const at = sql`${s.cutoff.toISOString()}::timestamptz`;
    const { visits } = await db.transaction(async (tx) => {
      await endBreak(tx, s.id, at);
      await tx.update(workSessions).set({ clockOutAt: sql`greatest(${at}, ${workSessions.clockInAt})`, clockOutReason: 'auto_day_end', needsReview: true })
        .where(and(eq(workSessions.id, s.id), isNull(workSessions.clockOutAt)));
      await stopEntries(tx, eq(timeEntries.membershipId, s.m), 'day_end', at);
      return { visits: await closeVisits(tx, eq(roomAttendance.membershipId, s.m), 'day_end') };
    });
    hub?.emit(`user:${s.m}`, 'attendance');
    hub?.emit(`user:${s.m}`, 'timer');
    if (visits.length) hub?.emit(`org:${s.orgId}`, 'rooms:changed');
    hub?.touch(s.orgId, s.m);
  }
  return due.length;
}

/** FR-10.7: an approved correction sets that date's workday to [start, end] (reason "supervisor"). */
export async function applyWorkdayCorrection(tx: Tx, orgId: string, membershipId: string, start: Date, end: Date) {
  const h = await orgHours(tx, orgId);
  const date = partsIn(start, h.tz).date;
  const workday = await isWorkday(tx, orgId, date, h);
  const values = { clockInAt: start, clockOutAt: end, clockOutReason: 'supervisor' as const, lateMinutes: lateMinutesFor(start, date, h, workday), earlyLeaveMinutes: earlyMinutesFor(end, date, h, workday), needsReview: false };
  const [s] = await tx.select({ id: workSessions.id, open: sql<boolean>`${workSessions.clockOutAt} IS NULL` }).from(workSessions).where(and(eq(workSessions.membershipId, membershipId), eq(workSessions.workDate, date))).for('update').limit(1);
  if (s?.open) throw conflict('That day is still open (they are clocked in). Approve the fix after they clock out.');
  if (s) {
    await endBreak(tx, s.id, sql`${end.toISOString()}::timestamptz`);
    await tx.update(workSessions).set(values).where(eq(workSessions.id, s.id));
    return s.id;
  }
  const [n] = await tx.insert(workSessions).values({ orgId, membershipId, workDate: date, ...values }).returning({ id: workSessions.id });
  return n!.id;
}

/** FR-10.8 per-member, per-day report. Three queries for any number of people and days. */
export async function attendanceReport(db: DB, orgId: string, people: { id: string; name: string; joinedAt: Date }[], from: string, to: string) {
  const h = await orgHours(db, orgId);
  const ids = people.map((p) => p.id);
  const inRange = and(eq(workSessions.orgId, orgId), gte(workSessions.workDate, from), lte(workSessions.workDate, to), ids.length ? inArray(workSessions.membershipId, ids) : sql`false`);
  const [sessions, breaks, hols] = await Promise.all([
    db.select().from(workSessions).where(inRange),
    db.select({ s: workBreaks.workSessionId, sec: sql<number>`coalesce(sum(extract(epoch FROM (coalesce(${workBreaks.endedAt}, now()) - ${workBreaks.startedAt}))), 0)::int`, open: sql<boolean>`bool_or(${workBreaks.endedAt} IS NULL)` })
      .from(workBreaks).innerJoin(workSessions, eq(workSessions.id, workBreaks.workSessionId)).where(inRange).groupBy(workBreaks.workSessionId),
    db.select({ date: holidays.holidayDate, name: holidays.name }).from(holidays).where(and(eq(holidays.orgId, orgId), gte(holidays.holidayDate, from), lte(holidays.holidayDate, to))),
  ]);
  const now = new Date();
  const today = partsIn(now, h.tz).date;
  const dates = datesBetween(from, to);
  const sess = new Map(sessions.map((s) => [`${s.membershipId}|${s.workDate}`, s]));
  const brk = new Map(breaks.map((b) => [b.s, b]));
  const hol = new Map(hols.map((x) => [x.date, x.name]));
  const members = people.map((p) => {
    // Days before the member joined, or before the organization started counting attendance, are never absences.
    const joined = [partsIn(p.joinedAt, h.tz).date, h.since].sort()[1]!;
    const totals = { present: 0, late: 0, absent: 0, workedSeconds: 0, lateMinutes: 0, earlyLeaveMinutes: 0 };
    const days = dates.map((date) => {
      const s = sess.get(`${p.id}|${date}`);
      const holiday = hol.get(date) ?? null;
      let status: DayStatus;
      if (s) status = s.lateMinutes > 0 ? 'late' : 'present';
      else if (date < joined) status = 'not_joined';
      else if (holiday) status = 'holiday';
      else if (!h.workDays.includes(isoWeekday(date))) status = 'off';
      else if (date > today) status = 'future';
      else if (date === today && now < instantOf(date, h.workEnd, h.tz)) status = 'pending';
      else status = 'absent';
      const b = s ? brk.get(s.id) : undefined;
      const worked = s ? Math.max(0, Math.round(((s.clockOutAt ?? now).getTime() - s.clockInAt.getTime()) / 1000) - (b?.sec ?? 0)) : 0;
      if (status === 'present' || status === 'late') totals.present++;
      if (status === 'late') totals.late++;
      if (status === 'absent') totals.absent++;
      totals.workedSeconds += worked;
      totals.lateMinutes += s?.lateMinutes ?? 0;
      totals.earlyLeaveMinutes += s?.earlyLeaveMinutes ?? 0;
      return {
        date, status, holiday, clockInAt: s?.clockInAt ?? null, clockOutAt: s?.clockOutAt ?? null, clockOutReason: s?.clockOutReason ?? null,
        workedSeconds: worked, breakSeconds: b?.sec ?? 0, onBreak: !!b?.open && !s?.clockOutAt,
        lateMinutes: s?.lateMinutes ?? 0, earlyLeaveMinutes: s?.earlyLeaveMinutes ?? 0, needsReview: s?.needsReview ?? false,
      };
    });
    return { id: p.id, name: p.name, days, totals };
  });
  return { from, to, today, hours: h, dates, holidays: hols, members };
}
