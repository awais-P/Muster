import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rate-limit';
import { rowsOf } from '../src/lib/sql';
import { addDays, instantOf, partsIn } from '../src/lib/tz';
import { earlyMinutesFor, lateMinutesFor, runDayEnd, type Hours } from '../src/modules/attendance/service';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let teamId = '';
const today = () => partsIn(new Date(), 'UTC').date;

/** Every day is a working day in UTC, so the tests do not depend on when they run. */
beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000);
  tok.owner = (await h.signup('owner@a.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, role] of [['sup', 'supervisor'], ['dev', 'member'], ['qa', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@a.test`, `${key} Person`)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  teamId = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  for (const k of ['dev', 'qa']) await h.call('POST', `/o/acme/teams/${teamId}/members`, { token: tok.owner, body: { membershipId: mid[k] } });
  await h.deps.db.execute(sql`UPDATE organizations SET timezone = 'UTC', work_days = '{1,2,3,4,5,6,7}', work_start = '00:00', work_end = '23:59', late_after_minutes = 0`);
  // Everyone joined ten days ago, so earlier days can be absences.
  await h.deps.db.execute(sql`UPDATE memberships SET joined_at = now() - interval '10 days'`);
  await h.deps.db.execute(sql`UPDATE organizations SET attendance_since = current_date - 10`);
});
afterAll(async () => { await h.close(); });

const A = (who: string, method: string, path: string, body?: unknown) => h.call(method, `/o/acme/attendance${path}`, { token: tok[who], body });

describe('time-zone and minute rules', () => {
  const hours: Hours = { tz: 'Asia/Karachi', workDays: [1, 2, 3, 4, 5], workStart: '09:00', workEnd: '18:00', grace: 15, since: '2026-01-01' };
  it('converts wall-clock times in the org zone and applies the grace period', () => {
    expect(instantOf('2026-12-07', '09:00', 'Asia/Karachi').toISOString()).toBe('2026-12-07T04:00:00.000Z');
    expect(lateMinutesFor(new Date('2026-12-07T04:10:00Z'), '2026-12-07', hours, true)).toBe(0); // inside the grace
    expect(lateMinutesFor(new Date('2026-12-07T04:40:00Z'), '2026-12-07', hours, true)).toBe(25); // 40 − 15
    expect(lateMinutesFor(new Date('2026-12-07T04:40:00Z'), '2026-12-07', hours, false)).toBe(0); // not a working day
    expect(earlyMinutesFor(new Date('2026-12-07T12:30:00Z'), '2026-12-07', hours, true)).toBe(30);
  });
});

describe('FR-10.1 clock in, breaks, clock out', () => {
  it('one workday per day; breaks pause the timer; clocking out stops the timer and leaves the room', async () => {
    const r = await A('dev', 'POST', '/clock-in');
    expect(r.status).toBe(201);
    expect(r.body.session.workDate).toBe(today());
    expect(r.body.session.lateMinutes).toBeGreaterThanOrEqual(0);
    expect((await A('dev', 'POST', '/clock-in')).status).toBe(409);

    // A timer and a room visit, both ended by clocking out.
    await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'ERP', key: 'ERP', teamId } });
    const t = (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: 'Work' } })).body.task;
    const dev = (await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.stages.find((s: any) => s.name === 'Development').id;
    await h.call('PUT', `/o/acme/tasks/${t.id}/stages/${dev}/assignees`, { token: tok.sup, body: { assigneeIds: [mid.dev] } });
    const a = (await h.call('GET', '/o/acme/my-tasks', { token: tok.dev })).body.tasks[0].assignmentId;
    await h.call('POST', '/o/acme/time/timer/start', { token: tok.dev, body: { assignmentId: a } });

    expect((await A('dev', 'POST', '/breaks/start', { reason: 'Lunch' })).status).toBe(200);
    expect((await h.call('GET', '/o/acme/time/timer', { token: tok.dev })).body.entry).toBeNull(); // a break pauses the timer
    expect((await A('dev', 'POST', '/breaks/start')).status).toBe(409);
    expect((await A('dev', 'GET', '/me')).body.today.onBreak).toBe(true);
    expect((await A('dev', 'POST', '/breaks/end')).status).toBe(200);

    await h.call('POST', '/o/acme/time/timer/start', { token: tok.dev, body: { assignmentId: a } });
    const room = (await h.call('POST', '/o/acme/rooms', { token: tok.sup, body: { name: 'Office' } })).body.room.id;
    await h.call('POST', `/o/acme/rooms/${room}/join`, { token: tok.dev });

    const out = await A('dev', 'POST', '/clock-out');
    expect(out.body).toMatchObject({ stoppedTimer: true, leftRoomId: room, session: { clockOutReason: 'manual' } });
    expect((await A('dev', 'POST', '/clock-in')).status).toBe(409); // once per working day
    const me = (await A('dev', 'GET', '/me')).body;
    expect(me.today.status).toMatch(/present|late/);
    expect(me.open).toBeNull();
  });
});

describe('FR-10.3 day-end close', () => {
  it('closes a workday left open past the cut-off, flags it, and stops the timer (day_end)', async () => {
    const yesterday = addDays(today(), -1);
    await h.deps.db.execute(sql`INSERT INTO work_sessions (id, org_id, membership_id, work_date, clock_in_at)
      SELECT gen_random_uuid(), org_id, id, ${yesterday}::date, ${yesterday}::date + time '08:00' FROM memberships WHERE id = ${mid.qa}`);
    await h.deps.db.execute(sql`UPDATE organizations SET work_end = '12:00'`);
    expect(await runDayEnd(h.deps.db, h.deps.hub, new Date(`${yesterday}T15:00:00Z`))).toBe(0); // not yet 4 h after 12:00
    expect(await runDayEnd(h.deps.db, h.deps.hub)).toBe(1);
    const [s] = rowsOf<{ clock_out_at: string; clock_out_reason: string; needs_review: boolean }>(await h.deps.db.execute(sql`SELECT clock_out_at, clock_out_reason, needs_review FROM work_sessions WHERE membership_id = ${mid.qa}`));
    expect(s).toMatchObject({ clock_out_reason: 'auto_day_end', needs_review: true });
    expect(new Date(s!.clock_out_at).toISOString()).toBe(`${yesterday}T16:00:00.000Z`);
    await h.deps.db.execute(sql`UPDATE organizations SET work_end = '23:59'`);
  });
});

describe('FR-10.2 / 10.8 / 10.9 reports and holidays', () => {
  it('past working days without a workday are absences; holidays never are; members only see their own', async () => {
    const from = addDays(today(), -3), to = addDays(today(), -1);
    const mine = (await A('qa', 'GET', `/report?from=${from}&to=${to}`)).body.members[0];
    expect(mine.days.map((d: any) => d.status)).toEqual(['absent', 'absent', 'present']); // yesterday's auto-closed day counts as present

    expect((await A('dev', 'POST', '/holidays', { date: from, name: 'Founders Day' })).status).toBe(403);
    const hol = (await A('owner', 'POST', '/holidays', { date: from, name: 'Founders Day' })).body.holiday;
    expect((await A('owner', 'POST', '/holidays', { date: from, name: 'Again' })).status).toBe(409);
    const after = (await A('qa', 'GET', `/report?from=${from}&to=${to}`)).body.members[0];
    expect(after.days[0]).toMatchObject({ status: 'holiday', holiday: 'Founders Day' });
    expect(after.totals.absent).toBe(1);
    await A('owner', 'DELETE', `/holidays/${hol.id}`); // removing a past holiday makes it an absence again
    expect((await A('qa', 'GET', `/report?from=${from}&to=${to}`)).body.members[0].days[0].status).toBe('absent');

    expect((await A('qa', 'GET', `/report?from=${from}&to=${to}&memberId=${mid.dev}`)).status).toBe(403);
    expect((await A('qa', 'GET', `/report?from=${from}&to=${to}&teamId=${teamId}`)).status).toBe(403);
    const team = (await A('sup', 'GET', `/report?from=${from}&to=${to}&teamId=${teamId}`)).body;
    expect(team.members.map((m: any) => m.name)).toEqual(['dev Person', 'qa Person']); // not the lead themself
    expect((await A('sup', 'GET', `/report?from=${to}&to=${from}`)).status).toBe(400);
  });
});

describe('FR-10.7 corrections', () => {
  it('a missed clock-in is fixed only after a Supervisor approves it', async () => {
    const day = addDays(today(), -2);
    const body = { date: day, clockIn: `${day}T09:00:00Z`, clockOut: `${day}T17:00:00Z`, reason: 'Forgot to clock in' };
    expect((await A('dev', 'POST', '/corrections', { ...body, clockIn: `${addDays(day, -1)}T23:00:00Z` })).status).toBe(400);
    const req = (await A('dev', 'POST', '/corrections', body)).body.request;
    expect(req).toMatchObject({ kind: 'clock_in', status: 'pending', taskId: null });
    expect((await A('dev', 'POST', '/corrections', body)).status).toBe(409);
    expect((await h.call('GET', '/o/acme/time/requests', { token: tok.dev })).body.requests[0]).toMatchObject({ id: req.id, kind: 'clock_in', taskId: null });

    const approvals = (await h.call('GET', '/o/acme/time/approvals', { token: tok.sup })).body.requests;
    expect(approvals.find((r: any) => r.id === req.id)).toMatchObject({ kind: 'clock_in', memberName: 'dev Person' });
    expect((await h.call('POST', `/o/acme/time/requests/${req.id}/decide`, { token: tok.dev, body: { approve: true } })).status).toBe(403);
    expect((await h.call('POST', `/o/acme/time/requests/${req.id}/decide`, { token: tok.sup, body: { approve: true } })).status).toBe(200);

    const d = (await A('dev', 'GET', `/report?from=${day}&to=${day}`)).body.members[0].days[0];
    expect(d).toMatchObject({ status: 'late', clockOutReason: 'supervisor', workedSeconds: 8 * 3600 }); // 09:00 vs a 00:00 start
  });
});
