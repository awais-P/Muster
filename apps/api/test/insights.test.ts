// Module 13 — scorecards (FR-13.1–13.4) and team reports (FR-13.5).
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rate-limit';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let team = '';
let stages: { id: string; name: string }[] = [];
const S = (name: string) => stages.find((s) => s.name === name)!.id;

const newTask = async (title: string, extra: Record<string, unknown> = {}) =>
  (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title, ...extra } })).body.task;
const assign = (taskId: string, stage: string, who: string) =>
  h.call('PUT', `/o/acme/tasks/${taskId}/stages/${S(stage)}/assignees`, { token: tok.sup, body: { assigneeIds: [mid[who]] } });
const pass = (taskId: string, who: string) => h.call('POST', `/o/acme/tasks/${taskId}/pass`, { token: tok[who] });
const cards = async (who: string, days = 30) => (await h.call('GET', `/o/acme/insights/scorecards?days=${days}`, { token: tok[who] })).body;

/**
 * ERP team led by Sara: d1 passes 6 development stages (one is sent back and passed again), d2 passes 5 first
 * time, d3 passes only 2 (not enough data), qa does delivery.
 */
beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000);
  tok.owner = (await h.signup('owner@i.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, name, role] of [['sup', 'Sara Supervisor', 'supervisor'], ['d1', 'Dev One', 'member'], ['d2', 'Dev Two', 'member'], ['d3', 'Dev Three', 'member'], ['qa', 'Quinn Tester', 'member'], ['other', 'Omar Other', 'supervisor']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@i.test`, name)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  team = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'Web Team', leadId: mid.other } });
  for (const k of ['d1', 'd2', 'd3', 'qa']) await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.owner, body: { membershipId: mid[k] } });
  await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'ERP', key: 'ERP', teamId: team } });
  stages = (await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.stages;

  for (let i = 0; i < 6; i++) {
    const t = await newTask(`d1 task ${i}`, { estimateMinutes: 120, dueAt: new Date(Date.now() + 86_400_000).toISOString() });
    await assign(t.id, 'Development', 'd1');
    await assign(t.id, 'Delivery', 'qa');
    expect((await pass(t.id, 'd1')).status).toBe(200);
    if (i === 0) {
      expect((await h.call('POST', `/o/acme/tasks/${t.id}/send-back`, { token: tok.qa, body: { reason: 'Totals are wrong' } })).status).toBe(200);
      expect((await pass(t.id, 'd1')).status).toBe(200);
    }
  }
  for (let i = 0; i < 5; i++) {
    const t = await newTask(`d2 task ${i}`, { estimateMinutes: 60 });
    await assign(t.id, 'Development', 'd2');
    await pass(t.id, 'd2');
  }
  for (let i = 0; i < 2; i++) {
    const t = await newTask(`d3 task ${i}`);
    await assign(t.id, 'Development', 'd3');
    await pass(t.id, 'd3');
  }
  // d1's first three tasks are finished: two on time, one late; one confirmed high-severity bug is d1's.
  const t0 = (await h.deps.db.execute(sql`SELECT id FROM tasks WHERE title = 'd1 task 0'`)) as unknown as { rows: { id: string }[] };
  const bug = await h.call('POST', '/o/acme/bugs', { token: tok.sup, body: { taskId: t0.rows[0]!.id, title: 'Wrong total', severity: 'high' } });
  await h.deps.db.execute(sql`UPDATE tasks SET status = 'done', completed_at = now() WHERE title IN ('d1 task 0', 'd1 task 1', 'd1 task 2')`);
  await h.deps.db.execute(sql`UPDATE tasks SET due_at = now() - interval '1 day' WHERE title = 'd1 task 2'`);
  await h.deps.db.execute(sql`UPDATE bug_reports SET attribution = 'confirmed', responsible_id = ${mid.d1} WHERE id = ${bug.body.bug.id}`);
  // d1 clocked in late once out of two days.
  await h.deps.db.execute(sql`INSERT INTO work_sessions (id, org_id, membership_id, work_date, clock_in_at, clock_out_at, late_minutes)
    SELECT gen_random_uuid(), org_id, id, current_date - d, now() - (d || ' days')::interval - interval '8 hours', now() - (d || ' days')::interval, CASE WHEN d = 1 THEN 20 ELSE 0 END
    FROM memberships, generate_series(1, 2) d WHERE id = ${mid.d1}`);
});
afterAll(async () => { await h.close(); });

describe('FR-13.1 / 13.2 scorecard numbers', () => {
  it('computes each dimension from the work, with effort as context only', async () => {
    const d1 = (await cards('sup')).members.find((m: any) => m.memberId === mid.d1);
    expect(d1.counts).toMatchObject({ passed: 7, firstPass: 6, tasksCompleted: 3, withDue: 3, onTime: 2, bugs: 1, bugPoints: 2, workdays: 2, lateDays: 1 });
    expect(d1.values).toMatchObject({ output: 14, firstPassYield: 0.857, bugRate: 0.667, timeliness: 0.667, punctuality: 0.5 });
    expect(d1.effort.attendedHours).toBe(16);
    expect(d1.kind).toBe('work');
    expect(d1.enoughData).toBe(true);
  });

  it('ranks inside the comparison group: percentiles and a weighted composite with its breakdown', async () => {
    const { members, weights } = await cards('sup');
    const d1 = members.find((m: any) => m.memberId === mid.d1), d2 = members.find((m: any) => m.memberId === mid.d2);
    expect(weights.output).toBe(30);
    expect(d1.group).toBe(d2.group);
    expect(d2.percentiles.firstPassYield).toBe(100);
    expect(d1.percentiles.firstPassYield).toBe(0);
    expect(d1.percentiles.output).toBe(100); // more, larger stages
    expect(typeof d1.score).toBe('number');
    expect(typeof d2.score).toBe('number');
  });

  it('BR-16: fewer than 5 passed stages → no score, "not enough data"', async () => {
    const d3 = (await cards('sup')).members.find((m: any) => m.memberId === mid.d3);
    expect(d3).toMatchObject({ enoughData: false, score: null, percentiles: null, noScoreReason: 'not_enough_data' });
    expect(d3.counts.passed).toBe(2);
  });
});

describe('FR-13.3 / 13.4 who sees what', () => {
  it('a member sees only their own card, with exactly the numbers their Supervisor sees', async () => {
    const mine = await cards('d1');
    expect(mine.members).toEqual([]);
    expect(mine.canRank).toBe(false);
    const sup = (await cards('sup')).members.find((m: any) => m.memberId === mid.d1);
    expect(mine.me).toEqual(sup);
  });

  it('a Supervisor sees their scope only; the Owner sees everyone', async () => {
    const sup = (await cards('sup')).members.map((m: any) => m.memberId).sort();
    expect(sup).toEqual([mid.d1, mid.d2, mid.d3, mid.qa].sort());
    expect((await cards('other')).members).toEqual([]);
    expect((await cards('owner')).members.length).toBe(7);
  });

  it('"top this week" uses a 7-day window; other windows are refused', async () => {
    expect((await cards('sup', 7)).days).toBe(7);
    expect((await h.call('GET', '/o/acme/insights/scorecards?days=90', { token: tok.sup })).status).toBe(400);
  });
});

describe('FR-13.5 team reports', () => {
  it('weekly throughput and bugs; per-stage cycle time and send-back (rework) rates', async () => {
    const r = await h.call('GET', '/o/acme/insights/reports', { token: tok.sup });
    expect(r.status).toBe(200);
    expect(r.body.teams).toEqual([{ id: team, name: 'ERP Team' }]);
    expect(r.body.weeks).toHaveLength(12);
    expect(r.body.weeks.reduce((s: number, w: any) => s + w.completed, 0)).toBe(3);
    expect(r.body.weeks.reduce((s: number, w: any) => s + w.bugsRaised, 0)).toBe(1);
    const dev = r.body.stages.find((s: any) => s.stage === 'Development');
    expect(dev).toMatchObject({ passes: 14, sentBackTo: 1 });
    expect(dev.reworkRate).toBeCloseTo(1 / 14, 3);
    expect(r.body.stages.find((s: any) => s.stage === 'Delivery')).toMatchObject({ sentBackFrom: 1 });
  });

  it('members cannot see reports; Supervisors only their own teams', async () => {
    expect((await h.call('GET', '/o/acme/insights/reports', { token: tok.d1 })).status).toBe(403);
    expect((await h.call('GET', `/o/acme/insights/reports?teamId=${team}`, { token: tok.other })).status).toBe(403);
    expect((await h.call('GET', `/o/acme/insights/reports?teamId=${team}&weeks=4`, { token: tok.owner })).body.weeks).toHaveLength(4);
  });
});
