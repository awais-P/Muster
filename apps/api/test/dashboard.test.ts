import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rate-limit';
import { rowsOf } from '../src/lib/sql';
import { workingDaysSince } from '../src/modules/dashboard/routes';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let stages: { id: string; name: string }[] = [];
const S = (name: string) => stages.find((s) => s.name === name)!.id;

/** Supervisor "sup" leads the ERP team (dev, qa); "outsider" is a member outside that team. */
beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000);
  tok.owner = (await h.signup('owner@d.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, role] of [['sup', 'supervisor'], ['dev', 'member'], ['qa', 'member'], ['outsider', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@d.test`, `${key} Person`)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  const team = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  for (const k of ['dev', 'qa']) await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.owner, body: { membershipId: mid[k] } });
  await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'ERP', key: 'ERP', teamId: team } });
  stages = (await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.stages;
});
afterAll(async () => { await h.close(); });

const dash = (who: string, path: string) => h.call('GET', `/o/acme/dashboard${path}`, { token: tok[who] });
async function newTask(title: string, extra: object = {}) {
  const t = (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title, ...extra } })).body.task;
  await h.call('PUT', `/o/acme/tasks/${t.id}/stages/${S('Development')}/assignees`, { token: tok.sup, body: { assigneeIds: [mid.dev] } });
  await h.call('PUT', `/o/acme/tasks/${t.id}/stages/${S('Delivery')}/assignees`, { token: tok.sup, body: { assigneeIds: [mid.qa] } });
  return t.id as string;
}

describe('FR-7.6 access', () => {
  it('members get "not found" and the attempt is logged', async () => {
    const r = await dash('dev', '/board');
    expect(r.status).toBe(404);
    expect((await dash('dev', '/overview')).status).toBe(404);
    const logged = rowsOf<{ n: number }>(await h.deps.db.execute(sql`SELECT count(*)::int AS n FROM activity_log WHERE action = 'dashboard.denied' AND actor_id = ${mid.dev}`));
    expect(logged[0]!.n).toBe(2);
  });
});

describe('FR-7.1 live board', () => {
  it('shows people in scope with their running timer, open work and open bugs', async () => {
    const id = await newTask('Board task');
    const mine = (await h.call('GET', '/o/acme/my-tasks', { token: tok.dev })).body.tasks.find((t: any) => t.id === id);
    await h.call('POST', '/o/acme/time/timer/start', { token: tok.dev, body: { assignmentId: mine.assignmentId } });

    const board = (await dash('sup', '/board')).body;
    expect(board.members.map((m: any) => m.name).sort()).toEqual(['dev Person', 'qa Person']); // scope only, not the outsider
    const dev = board.members.find((m: any) => m.id === mid.dev);
    expect(dev).toMatchObject({ openAssignments: 1, openBugs: 0, running: { taskId: id, stageName: 'Development', projectKey: 'ERP' } });
    expect(dev.teamIds).toHaveLength(1);
    expect(board.members.find((m: any) => m.id === mid.qa).running).toBeNull();

    const all = (await dash('owner', '/board')).body.members;
    expect(all).toHaveLength(4); // Admins see everyone but themselves
    await h.call('POST', '/o/acme/time/timer/pause', { token: tok.dev });
    expect((await dash('sup', '/board')).body.members.find((m: any) => m.id === mid.dev).running).toBeNull();
  });
});

describe('FR-7.3 pipeline overview and FR-7.5 alerts', () => {
  it('counts tasks per stage and flags stuck and overdue tasks; moving on clears "stuck"', async () => {
    const stuckId = await newTask('Waiting forever');
    const lateId = await newTask('Late one', { dueAt: new Date(Date.now() - 2 * 86_400_000).toISOString() });
    await h.deps.db.execute(sql`UPDATE tasks SET stage_entered_at = now() - interval '14 days' WHERE id = ${stuckId}`);

    const o = (await dash('sup', '/overview')).body;
    const erp = o.projects.find((p: any) => p.key === 'ERP');
    expect(erp.stages.find((s: any) => s.name === 'Development').count).toBe(3);
    expect(erp.stages.map((s: any) => s.name)).not.toContain('Done');
    expect(o.stuck.map((t: any) => t.id)).toEqual([stuckId]);
    expect(o.stuck[0].daysInStage).toBeGreaterThanOrEqual(8); // working days, weekends excluded
    expect(o.overdue.map((t: any) => t.id)).toEqual([lateId]);
    expect(erp).toMatchObject({ stuck: 1, overdue: 1, open: 3 });

    await h.call('POST', `/o/acme/tasks/${stuckId}/pass`, { token: tok.dev });
    expect((await dash('sup', '/overview')).body.stuck).toEqual([]); // the engine restarts the stage clock

    await h.call('PATCH', '/o/acme/projects/ERP', { token: tok.sup, body: { stuckAfterDays: 10 } });
    expect((await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.project.stuckAfterDays).toBe(10);
  });

  it('flags a timer waiting on "Still working?"', async () => {
    const id = await newTask('Long timer');
    const mine = (await h.call('GET', '/o/acme/my-tasks', { token: tok.dev })).body.tasks.find((t: any) => t.id === id);
    await h.call('POST', '/o/acme/time/timer/start', { token: tok.dev, body: { assignmentId: mine.assignmentId } });
    expect((await dash('sup', '/overview')).body.timers).toEqual([]);
    await h.deps.db.execute(sql`UPDATE time_entries SET prompted_at = now() WHERE membership_id = ${mid.dev} AND ended_at IS NULL`);
    expect((await dash('sup', '/overview')).body.timers).toMatchObject([{ m: mid.dev, memberName: 'dev Person', taskId: id }]);
    await h.call('POST', '/o/acme/time/timer/pause', { token: tok.dev });
  });
});

describe('FR-7.2 member page', () => {
  it('shows open work, this week, bugs and send-backs — only for people in scope', async () => {
    const id = await newTask('Sent back task');
    await h.call('POST', `/o/acme/tasks/${id}/pass`, { token: tok.dev });
    await h.call('POST', `/o/acme/tasks/${id}/send-back`, { token: tok.qa, body: { reason: 'Totals are off' } });

    const page = (await dash('sup', `/members/${mid.dev}`)).body;
    expect(page.member).toMatchObject({ id: mid.dev, name: 'dev Person' });
    expect(page.assignments.some((a: any) => a.taskId === id)).toBe(true);
    expect(page.sendBacks).toMatchObject([{ taskId: id, reason: 'Totals are off', actorName: 'qa Person' }]);
    expect(page.week.days).toHaveLength(7);
    expect(page.week.total).toBeGreaterThanOrEqual(0);

    // A bug they only fix does not count against them; one attributed to them does (once confirmed).
    const bug = (await h.call('POST', '/o/acme/bugs', { token: tok.sup, body: { taskId: id, title: 'Totals are off', severity: 'high' } })).body.bug;
    expect((await dash('sup', `/members/${mid.dev}`)).body.bugSummary).toEqual({ confirmed: 0, pending: 0 });
    await h.call('PUT', `/o/acme/bugs/${bug.id}/attribution`, { token: tok.sup, body: { responsibleId: mid.dev, attribution: 'confirmed' } });
    expect((await dash('sup', `/members/${mid.dev}`)).body.bugSummary).toEqual({ confirmed: 1, pending: 0 });

    expect((await dash('sup', `/members/${mid.outsider}`)).status).toBe(404);
    expect((await dash('sup', `/members/${mid.sup}`)).status).toBe(404);
    expect((await dash('owner', `/members/${mid.outsider}`)).status).toBe(200);
  });
});

describe('working days', () => {
  it('skips non-working days in the org time zone', () => {
    const fri = new Date('2026-12-04T10:00:00Z'), mon = new Date('2026-12-07T10:00:00Z'), wed = new Date('2026-12-09T10:00:00Z');
    expect(workingDaysSince(fri, mon, 'UTC', [1, 2, 3, 4, 5])).toBe(1);
    expect(workingDaysSince(fri, wed, 'UTC', [1, 2, 3, 4, 5])).toBe(3);
    expect(workingDaysSince(fri, fri, 'UTC', [1, 2, 3, 4, 5])).toBe(0);
  });
});
