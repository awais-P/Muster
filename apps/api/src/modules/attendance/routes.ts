// /o/:slug/attendance — Module 10: clock in/out and breaks (FR-10.1), reports (FR-10.8), holidays (FR-10.9),
// correction requests (FR-10.7; approved through the same queue as time requests, FR-5.8).
import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import { atLeast, attendanceCorrectionSchema, attendanceReportSchema, breakSchema, holidaySchema, holidaysQuerySchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { holidays, memberships, teamMembers, teams, timeRequests, users, workSessions } from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { addDays, partsIn } from '../../lib/tz';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { inScope, scopeOf } from '../members/scope';
import { attendanceReport, clockIn, clockOut, orgHours, startBreak, stopBreak } from './service';
import { notify, reviewersOf } from '../notifications/service';

const CORRECTION_WINDOW_DAYS = 14;

export const attendanceRoutes = (deps: Deps) => {
  const { db, hub } = deps;
  const after = (orgId: string, membershipId: string, extra?: { roomsChanged?: boolean }) => {
    hub.emit(`user:${membershipId}`, 'attendance');
    hub.emit(`user:${membershipId}`, 'timer');
    if (extra?.roomsChanged) hub.emit(`org:${orgId}`, 'rooms:changed');
    hub.touch(orgId, membershipId);
  };

  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    /** Today's workday for the clock-in widget. */
    .get('/me', async (c) => {
      const { org, membership } = c.var.member;
      const [u] = await db.select({ name: users.fullName, joinedAt: memberships.joinedAt }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.id, membership.id)).limit(1);
      const h = await orgHours(db, org.id);
      const today = partsIn(new Date(), h.tz).date;
      // Include yesterday so a workday still open past midnight shows as open.
      const r = await attendanceReport(db, org.id, [{ id: membership.id, name: u!.name, joinedAt: u!.joinedAt }], addDays(today, -1), today);
      const days = r.members[0]!.days;
      const open = days.find((d) => d.clockInAt && !d.clockOutAt);
      return c.json({ serverNow: new Date().toISOString(), today: days[1]!, open: open ?? null, hours: h });
    })
    .post('/clock-in', async (c) => {
      const { org, membership } = c.var.member;
      const s = await db.transaction(async (tx) => {
        await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.id, membership.id)).for('update');
        return clockIn(tx, org.id, membership.id);
      });
      after(org.id, membership.id);
      return c.json({ session: s }, 201);
    })
    .post('/clock-out', async (c) => {
      const { org, membership } = c.var.member;
      const r = await db.transaction((tx) => clockOut(tx, org.id, membership.id));
      after(org.id, membership.id, { roomsChanged: !!r.leftRoomId });
      return c.json(r);
    })
    .post('/breaks/start', validate('json', breakSchema), async (c) => {
      const { org, membership } = c.var.member;
      await db.transaction((tx) => startBreak(tx, membership.id, c.req.valid('json').reason));
      after(org.id, membership.id);
      return c.json({ ok: true });
    })
    .post('/breaks/end', async (c) => {
      const { org, membership } = c.var.member;
      await db.transaction((tx) => stopBreak(tx, membership.id));
      after(org.id, membership.id);
      return c.json({ ok: true });
    })

    /** FR-10.8: yourself by default; a member or a team in your scope; members only ever see their own. */
    .get('/report', validate('query', attendanceReportSchema), async (c) => {
      const { org, membership } = c.var.member;
      const q = c.req.valid('query');
      const scope = await scopeOf(db, org.id, membership);
      let ids: string[];
      if (q.teamId) {
        if (!atLeast(membership.role, 'supervisor')) throw forbidden('Only Supervisors and Admins can see team reports');
        const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, q.teamId), eq(teams.orgId, org.id))).limit(1);
        if (!t) throw notFound('Team not found');
        const rows = await db.select({ id: teamMembers.membershipId }).from(teamMembers).where(eq(teamMembers.teamId, q.teamId));
        ids = rows.map((r) => r.id).filter((id) => id !== membership.id && inScope(scope, id));
      } else {
        const id = q.memberId ?? membership.id;
        if (id !== membership.id && (!atLeast(membership.role, 'supervisor') || !inScope(scope, id))) throw forbidden('You can only see attendance for yourself and people you supervise');
        ids = [id];
      }
      const people = ids.length ? await db.select({ id: memberships.id, name: users.fullName, joinedAt: memberships.joinedAt }).from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.orgId, org.id), inArray(memberships.id, ids), inArray(memberships.status, ['active', 'suspended']))).orderBy(asc(users.fullName)).limit(300) : [];
      if (q.memberId && !people.length) throw notFound('Member not found');
      return c.json(await attendanceReport(db, org.id, people, q.from, q.to));
    })

    /** FR-10.7: fix a missed clock-in or clock-out; applied when a Supervisor approves (Time → Approvals). */
    .post('/corrections', validate('json', attendanceCorrectionSchema), async (c) => {
      const { org, membership } = c.var.member;
      const b = c.req.valid('json');
      const h = await orgHours(db, org.id);
      const start = new Date(b.clockIn), end = new Date(b.clockOut);
      const today = partsIn(new Date(), h.tz).date;
      if (b.date > today) throw badRequest('That day has not happened yet', { date: 'In the future' });
      if (b.date < addDays(today, -CORRECTION_WINDOW_DAYS)) throw badRequest(`Corrections can go back ${CORRECTION_WINDOW_DAYS} days at most`, { date: `At most ${CORRECTION_WINDOW_DAYS} days ago` });
      if (partsIn(start, h.tz).date !== b.date) throw badRequest('Clock-in must be on that day', { clockIn: 'Must be on that day' });
      if (end.getTime() > Date.now()) throw badRequest('Clock-out cannot be in the future', { clockOut: 'In the future' });
      // Pending fixes around that day (wide UTC window), then matched on the org-local date.
      const dayStart = new Date(`${addDays(b.date, -1)}T00:00:00Z`), dayEnd = new Date(`${addDays(b.date, 2)}T00:00:00Z`);
      const near = await db.select({ start: timeRequests.requestedStart }).from(timeRequests)
        .where(and(eq(timeRequests.membershipId, membership.id), eq(timeRequests.status, 'pending'), inArray(timeRequests.kind, ['clock_in', 'clock_out']),
          gte(timeRequests.requestedStart, dayStart), lt(timeRequests.requestedStart, dayEnd)));
      if (near.some((r) => partsIn(r.start, h.tz).date === b.date)) throw conflict('You already have a pending correction for that day');
      const [s] = await db.select({ id: workSessions.id, clockOutAt: workSessions.clockOutAt }).from(workSessions).where(and(eq(workSessions.membershipId, membership.id), eq(workSessions.workDate, b.date))).limit(1);
      if (s && !s.clockOutAt) throw conflict('You are still clocked in for that day. Clock out first, then request a fix.');
      const [r] = await db.insert(timeRequests).values({
        orgId: org.id, membershipId: membership.id, kind: s ? 'clock_out' : 'clock_in', requestedStart: start, requestedEnd: end, reason: b.reason,
      }).returning();
      await notify(db, deps.hub, { orgId: org.id, to: await reviewersOf(db, org.id, membership.id), type: 'time_request_new', entityType: 'time_request', entityId: r!.id, actorId: membership.id,
        payload: { kind: r!.kind, date: b.date, start: r!.requestedStart, end: r!.requestedEnd } });
      return c.json({ request: r! }, 201);
    })

    // ── Holidays (FR-10.9): Admins maintain them; everyone can read them ──
    .get('/holidays', validate('query', holidaysQuerySchema), async (c) => {
      const { org } = c.var.member;
      const year = c.req.valid('query').year ?? new Date().getUTCFullYear();
      const rows = await db.select({ id: holidays.id, date: holidays.holidayDate, name: holidays.name }).from(holidays)
        .where(and(eq(holidays.orgId, org.id), gte(holidays.holidayDate, `${year}-01-01`), lt(holidays.holidayDate, `${year + 1}-01-01`))).orderBy(asc(holidays.holidayDate));
      return c.json({ year, holidays: rows, canEdit: atLeast(c.var.member.membership.role, 'admin') });
    })
    .post('/holidays', validate('json', holidaySchema), async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'admin')) throw forbidden('Only Owners and Admins can change holidays');
      const b = c.req.valid('json');
      const [h] = await db.insert(holidays).values({ orgId: org.id, holidayDate: b.date, name: b.name }).returning()
        .catch((err: { code?: string; cause?: { code?: string } }) => {
          if (err?.code === '23505' || err?.cause?.code === '23505') throw conflict('There is already a holiday on that date', { date: 'Already a holiday' });
          throw err;
        });
      await audit(db, { orgId: org.id, actorId: membership.id, action: 'attendance.holiday_added', entityType: 'attendance', entityId: h!.id, changes: b });
      return c.json({ holiday: h! }, 201);
    })
    .delete('/holidays/:id', async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'admin')) throw forbidden('Only Owners and Admins can change holidays');
      const gone = await db.delete(holidays).where(and(eq(holidays.id, c.req.param('id')), eq(holidays.orgId, org.id))).returning();
      if (!gone.length) throw notFound('Holiday not found');
      await audit(db, { orgId: org.id, actorId: membership.id, action: 'attendance.holiday_removed', entityType: 'attendance', entityId: gone[0]!.id, changes: { date: gone[0]!.holidayDate, name: gone[0]!.name } });
      return c.json({ ok: true });
    });
};
