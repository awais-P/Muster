// Regression tests for bugs found in the cross-module audit (2026-12-19).
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rate-limit';
import { rowsOf } from '../src/lib/sql';
import { Hub } from '../src/realtime/hub';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};

beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000);
  tok.owner = (await h.signup('owner@a.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, role] of [['sup', 'supervisor'], ['dev', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@a.test`, `${key} Person`)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
});
afterAll(async () => { await h.close(); });

const karachiDay = (daysAgo: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date(Date.now() - daysAgo * 86_400_000));
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:00`).toISOString(); // Asia/Karachi has no DST
const memberId = async (email: string) => (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members.find((m: any) => m.email === email);

describe('bad input in the URL', () => {
  it('a malformed id is a 404, never a 500', async () => {
    for (const [method, path] of [['GET', '/o/acme/tasks/not-a-uuid'], ['GET', '/o/acme/bugs/zzz'], ['DELETE', '/o/acme/time/requests/zzz'],
      ['GET', '/o/acme/rooms/zzz'], ['GET', '/o/acme/dashboard/members/zzz']] as const) {
      const r = await h.call(method, path, { token: tok.owner });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
  });
});

describe('Modules 1–2: scope, invitations, sign-in', () => {
  it('a team lead cannot pull the Owner (or other managers) into their scope', async () => {
    const team = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'Lead Team', leadId: mid.sup } })).body.team.id;
    expect((await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.sup, body: { membershipId: mid.owner } })).status).toBe(403);
    expect((await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.sup, body: { membershipId: mid.dev } })).status).toBe(201);
    // Even if an Admin puts the Owner in the team, the Supervisor still cannot see or review the Owner's time.
    await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.owner, body: { membershipId: mid.owner } });
    expect((await h.call('GET', `/o/acme/time/timesheet?memberId=${mid.owner}`, { token: tok.sup })).status).toBe(403);
    expect((await h.call('GET', `/o/acme/time/timesheet?memberId=${mid.dev}`, { token: tok.sup })).status).toBe(200);
  });

  it('an invite link dies with its inviter; someone removed can be invited back', async () => {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role: 'admin' } });
    const adm = (await h.signup('adm@a.test', 'Ada Admin')).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: adm });
    const admId = (await memberId('adm@a.test')).id;
    const link = (await h.call('POST', '/o/acme/invitations', { token: adm, body: { kind: 'link', role: 'admin' } })).body.link;
    expect((await h.call('DELETE', `/o/acme/members/${admId}`, { token: tok.owner })).status).toBe(200);
    const sneaky = (await h.signup('sneaky@a.test', 'Sneaky')).token;
    expect((await h.call('POST', `/invitations/${h.tokenFrom(link)}/accept`, { token: sneaky })).status).toBe(404);
    // The removed Admin comes back as a Member through a fresh invitation (the old membership row is reused).
    expect((await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'email', email: 'adm@a.test', role: 'member' } })).status).toBe(201);
    expect((await h.call('POST', `/invitations/${h.tokenFrom(h.lastLink('adm@a.test'))}/accept`, { token: adm })).status).toBe(200);
    const back = await memberId('adm@a.test');
    expect([back.status, back.role]).toEqual(['active', 'member']);
  });

  it('parallel password guesses still hit the lockout', async () => {
    await h.signup('lock@a.test', 'Lock Test');
    const tries = await Promise.all(Array.from({ length: 12 }, () => h.call('POST', '/auth/login', { body: { email: 'lock@a.test', password: 'wrong password here' } })));
    expect(tries.filter((r) => r.status === 401).length).toBeLessThanOrEqual(5);
    expect(tries.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(7);
  });

  it('suspending someone clocks them out, takes them out of rooms and cuts their live connection', async () => {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role: 'member' } });
    const t = (await h.signup('sus@a.test', 'Sue Spended')).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: t });
    const id = (await memberId('sus@a.test')).id;
    expect((await h.call('POST', '/o/acme/attendance/clock-in', { token: t })).status).toBeLessThan(300);
    const room = (await h.call('POST', '/o/acme/rooms', { token: tok.owner, body: { name: 'Hall', kind: 'social', access: 'open' } })).body.room.id;
    expect((await h.call('POST', `/o/acme/rooms/${room}/join`, { token: t })).status).toBe(200);
    expect((await h.call('POST', `/o/acme/members/${id}/suspend`, { token: tok.owner })).status).toBe(200);
    const open = await h.deps.db.execute(sql`SELECT (SELECT count(*) FROM work_sessions WHERE membership_id = ${id} AND clock_out_at IS NULL)::int AS s,
      (SELECT count(*) FROM room_attendance WHERE membership_id = ${id} AND left_at IS NULL)::int AS v`);
    expect(rowsOf(open)[0]).toEqual({ s: 0, v: 0 });
    expect(h.deps.hub.kicked).toContain(id);
  });
});

describe('Modules 3–6', () => {
  it('a timesheet from another organization is never readable', async () => {
    const other = (await h.signup('other@a.test', 'Other Owner')).token;
    await h.call('POST', '/orgs', { token: other, body: { name: 'Other', slug: 'other-co' } });
    expect((await h.call('GET', `/o/other-co/time/timesheet?memberId=${mid.dev}`, { token: other })).status).toBe(404);
  });
});

describe('Modules 8–10', () => {
  it('presence stays Available while the app says it is active (no silent Away after 10 minutes)', () => {
    const hub = new Hub();
    hub.connect('org', 'm1', 'd1');
    expect(hub.deviceState('m1', Date.now() + 60 * 60_000)).toBe('available');
    hub.activity('m1', 'd1', false);
    expect(hub.deviceState('m1')).toBe('away');
  });

  it('archived rooms are read-only', async () => {
    const room = (await h.call('POST', '/o/acme/rooms', { token: tok.owner, body: { name: 'Old', kind: 'social', access: 'open' } })).body.room.id;
    await h.call('POST', `/o/acme/rooms/${room}/archive`, { token: tok.owner, body: { archived: true } });
    expect((await h.call('PATCH', `/o/acme/rooms/${room}`, { token: tok.owner, body: { name: 'Renamed' } })).status).toBe(409);
  });

  it('corrections: none while the day is still open; neighbouring days do not block each other', async () => {
    expect((await h.call('POST', '/o/acme/attendance/clock-in', { token: tok.dev })).status).toBeLessThan(300);
    const fix = (date: string) => h.call('POST', '/o/acme/attendance/corrections', { token: tok.dev, body: { date, clockIn: at(date, '09:00'), clockOut: at(date, '10:00'), reason: 'Forgot to clock in' } });
    const today = karachiDay(0);
    if (new Date(at(today, '10:00')) < new Date()) expect((await fix(today)).status).toBe(409);
    await h.call('POST', '/o/acme/attendance/clock-out', { token: tok.dev });
    expect((await fix(karachiDay(3))).status).toBe(201);
    expect((await fix(karachiDay(4))).status).toBe(201);
    expect((await fix(karachiDay(4))).status).toBe(409);
  });

  it('an unknown time zone is refused when creating an organization', async () => {
    const t = (await h.signup('tz@a.test', 'Tz Test')).token;
    expect((await h.call('POST', '/orgs', { token: t, body: { name: 'Tz', slug: 'tz-co', timezone: 'Foo/Bar' } })).status).toBe(400);
  });
});
