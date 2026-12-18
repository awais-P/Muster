import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rate-limit';
import { rowsOf } from '../src/lib/sql';
import { runTimerJobs } from '../src/modules/time/service';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let team = '';
let stages: { id: string; name: string }[] = [];
const S = (name: string) => stages.find((s) => s.name === name)!.id;

/** Org with an owner, supervisor "sup" leading the team that owns ERP, and members added per test (no shared timers). */
beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000); // this file signs up more people than the per-IP limit allows
  tok.owner = (await h.signup('owner@t.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  await addMember('sup', 'supervisor');
  team = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'ERP', key: 'ERP', teamId: team } });
  stages = (await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.stages;
});
afterAll(async () => { await h.close(); });

async function addMember(key: string, role: 'member' | 'supervisor' = 'member') {
  const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
  tok[key] = (await h.signup(`${key}@t.test`, `${key} Person`)).token;
  await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  const list = (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members;
  mid[key] = list.find((m: any) => m.email === `${key}@t.test`).id;
  if (team) await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.owner, body: { membershipId: mid[key] } });
}
/** A task with `who` on Development; returns the task id and that person's assignment id. */
async function taskFor(who: string, title = 'Timed task') {
  const t = (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title } })).body.task;
  await h.call('PUT', `/o/acme/tasks/${t.id}/stages/${S('Development')}/assignees`, { token: tok.sup, body: { assigneeIds: [mid[who]] } });
  const mine = (await h.call('GET', '/o/acme/my-tasks', { token: tok[who] })).body.tasks.find((x: any) => x.id === t.id);
  return { taskId: t.id as string, assignmentId: mine.assignmentId as string };
}
const time = (who: string, method: string, path: string, body?: object) => h.call(method, `/o/acme/time${path}`, { token: tok[who], body });
const start = (who: string, assignmentId: string) => time(who, 'POST', '/timer/start', { assignmentId });
const exec = (q: ReturnType<typeof sql>) => h.deps.db.execute(q);
/** Moves the running entry of `who` so it started `minutes` ago (tests cannot wait real time). */
const startedAgo = (who: string, minutes: number) =>
  exec(sql`UPDATE time_entries SET started_at = now() - make_interval(mins => ${minutes}) WHERE membership_id = ${mid[who]} AND ended_at IS NULL`);
const entries = async (who: string) => (await time(who, 'GET', `/entries?from=${encodeURIComponent(new Date(Date.now() - 30 * 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`)).body.entries;
const detail = async (taskId: string, who = 'sup') => (await h.call('GET', `/o/acme/tasks/${taskId}`, { token: tok[who] })).body;
const hoursAgo = (n: number) => new Date(Date.now() - n * 3600_000).toISOString();

describe('FR-5.1 … 5.3 start, switch, pause', () => {
  it('starts only on your own assignment, keeps one timer per person, and pause adds to the totals', async () => {
    await addMember('ann');
    const a = await taskFor('ann', 'First');
    const b = await taskFor('ann', 'Second');
    expect((await start('sup', a.assignmentId)).status).toBe(403); // not their assignment

    const first = await start('ann', a.assignmentId);
    expect(first.status).toBe(200);
    expect(first.body.entry).toMatchObject({ taskId: a.taskId, stageName: 'Development' });
    expect((await detail(a.taskId)).task.status).toBe('in_progress');
    expect((await start('ann', a.assignmentId)).body.entry.id).toBe(first.body.entry.id); // idempotent

    await startedAgo('ann', 30);
    const switched = await start('ann', b.assignmentId); // starting another task ends the first one
    expect(switched.body.entry.taskId).toBe(b.taskId);
    const list = await entries('ann');
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ taskId: a.taskId, endReason: 'switch_task' });
    expect(list[0].durationSeconds).toBeGreaterThanOrEqual(1799);
    expect((await detail(a.taskId)).task.trackedSeconds).toBeGreaterThanOrEqual(1799);

    const paused = await time('ann', 'POST', '/timer/pause');
    expect(paused.body.entry).toBeNull();
    expect((await entries('ann'))[1].endReason).toBe('pause');
  });
});

describe('FR-5.4 timers stop when the work moves on', () => {
  it('passing, unassigning and suspending all end the running timer', async () => {
    await addMember('ben');
    const t1 = await taskFor('ben', 'Pass me');
    await start('ben', t1.assignmentId);
    await h.call('POST', `/o/acme/tasks/${t1.taskId}/pass`, { token: tok.ben });
    expect((await time('ben', 'GET', '/timer')).body.entry).toBeNull();
    expect((await entries('ben'))[0].endReason).toBe('stop');
    expect((await start('ben', t1.assignmentId)).status).toBe(400); // that stage is finished

    const t2 = await taskFor('ben', 'Unassign me');
    await start('ben', t2.assignmentId);
    await h.call('PUT', `/o/acme/tasks/${t2.taskId}/stages/${S('Development')}/assignees`, { token: tok.sup, body: { assigneeIds: [] } });
    expect((await time('ben', 'GET', '/timer')).body.entry).toBeNull();
    expect((await entries('ben'))[1].endReason).toBe('supervisor');

    const t3 = await taskFor('ben', 'Suspend me');
    await start('ben', t3.assignmentId);
    await h.call('POST', `/o/acme/tasks/${t3.taskId}/cancel`, { token: tok.sup, body: { reason: 'Not needed any more' } });
    expect((await entries('ben'))[2].endReason).toBe('supervisor');

    const t4 = await taskFor('ben', 'Suspend me too');
    await start('ben', t4.assignmentId);
    await h.call('POST', `/o/acme/members/${mid.ben}/suspend`, { token: tok.owner });
    const [row] = rowsOf<{ n: number }>(await exec(sql`SELECT count(*)::int AS n FROM time_entries WHERE membership_id = ${mid.ben} AND ended_at IS NULL`));
    expect(row!.n).toBe(0);
    await h.call('POST', `/o/acme/members/${mid.ben}/restore`, { token: tok.owner });
  });
});

describe('FR-5.6 check-ins and the max-hours stop', () => {
  it('asks "Still working?", ends an unanswered timer when it was asked, and caps long timers', async () => {
    await addMember('cat');
    await addMember('dan');
    await addMember('eve');
    for (const k of ['cat', 'dan', 'eve']) await start(k, (await taskFor(k)).assignmentId);
    await startedAgo('cat', 150); // past the 2-hour check-in → prompted
    await startedAgo('dan', 150);
    await startedAgo('eve', 11 * 60); // past the 10-hour cap

    expect(await runTimerJobs(h.deps.db)).toMatchObject({ prompted: 3, missed: 0, tooLong: 1 });
    expect((await time('cat', 'GET', '/timer')).body.entry.promptedAt).not.toBeNull();
    const confirmed = await time('cat', 'POST', '/timer/checkin');
    expect(confirmed.body.entry.promptedAt).toBeNull();

    await exec(sql`UPDATE time_entries SET prompted_at = now() - interval '11 minutes' WHERE membership_id = ${mid.dan} AND ended_at IS NULL`);
    expect(await runTimerJobs(h.deps.db)).toMatchObject({ missed: 1 });
    const [dan] = await entries('dan');
    expect(dan.endReason).toBe('checkin_missed');
    expect(Math.round(dan.durationSeconds / 60)).toBe(150 - 11); // ends when it was asked, not now
    expect((await time('dan', 'POST', '/timer/checkin')).status).toBe(400);

    const [eve] = await entries('eve');
    expect(eve).toMatchObject({ endReason: 'max_hours', durationSeconds: 10 * 3600 });
    expect((await time('cat', 'GET', '/timer')).body.entry).not.toBeNull(); // the confirmed one keeps running
  });
});

describe('FR-5.8 forgotten-time requests', () => {
  it('validates, needs someone else to approve, creates a manual entry and refuses overlaps', async () => {
    await addMember('fay');
    const t = await taskFor('fay');
    const req = (body: object) => time('fay', 'POST', '/requests', { taskId: t.taskId, reason: 'Forgot to start the timer', ...body });
    expect((await req({ start: hoursAgo(20 * 24), end: hoursAgo(20 * 24 - 1) })).status).toBe(400); // older than 14 days
    expect((await req({ start: hoursAgo(1), end: new Date(Date.now() + 3600_000).toISOString() })).status).toBe(400); // future
    expect((await req({ start: hoursAgo(3), end: hoursAgo(4) })).status).toBe(400); // end before start

    const r = await req({ start: hoursAgo(5), end: hoursAgo(3) });
    expect(r.status).toBe(201);
    expect((await time('fay', 'POST', `/requests/${r.body.request.id}/decide`, { approve: true })).status).toBe(403); // not your own
    expect((await time('sup', 'POST', `/requests/${r.body.request.id}/decide`, { approve: false })).status).toBe(400); // rejecting needs a note
    expect((await time('sup', 'GET', '/approvals')).body.requests.map((x: any) => x.id)).toContain(r.body.request.id);

    const ok = await time('sup', 'POST', `/requests/${r.body.request.id}/decide`, { approve: true });
    expect(ok.body.status).toBe('approved');
    const [e] = await entries('fay');
    expect(e).toMatchObject({ source: 'manual', durationSeconds: 7200 });
    expect((await detail(t.taskId)).task.trackedSeconds).toBe(7200);

    const overlap = await req({ start: hoursAgo(4), end: hoursAgo(2) });
    expect((await time('sup', 'POST', `/requests/${overlap.body.request.id}/decide`, { approve: true })).status).toBe(409);
    expect((await time('fay', 'GET', '/requests')).body.requests.find((x: any) => x.id === overlap.body.request.id).status).toBe('pending');
    expect((await time('fay', 'DELETE', `/requests/${overlap.body.request.id}`)).status).toBe(200); // withdraw
  });
});

describe('FR-5.9 corrections, FR-5.10 timesheets', () => {
  it('a supervisor corrects with a reason; approved weeks lock; an Admin can reopen', async () => {
    await addMember('gus');
    const t = await taskFor('gus');
    await start('gus', t.assignmentId);
    await startedAgo('gus', 60);
    await time('gus', 'POST', '/timer/pause');
    const [e] = await entries('gus');

    expect((await time('gus', 'PATCH', `/entries/${e.id}`, { endedAt: e.startedAt, reason: 'no' })).status).toBe(400); // a reason is required
    expect((await time('gus', 'PATCH', `/entries/${e.id}`, { startedAt: e.startedAt, reason: 'Fixing my own time' })).status).toBe(403);
    const startedAt = new Date(new Date(e.startedAt).getTime() + 30 * 60_000).toISOString();
    const fixed = await time('sup', 'PATCH', `/entries/${e.id}`, { startedAt, reason: 'Started later than the timer says' });
    expect(fixed.status).toBe(200);
    expect(Math.round(fixed.body.durationSeconds / 60)).toBe(30);
    expect(Math.round((await detail(t.taskId)).task.trackedSeconds / 60)).toBe(30);

    const sheet = (await time('gus', 'GET', '/timesheet')).body;
    expect(sheet.status).toBe('open');
    expect(Math.round(sheet.total / 60)).toBe(30);
    expect(sheet.tasks[0].label).toMatch(/^ERP-\d+$/);
    expect((await time('fay', 'GET', `/timesheet?memberId=${mid.gus}`)).status).toBe(403); // peers cannot see each other's time

    expect((await time('gus', 'POST', '/timesheet/submit', { week: sheet.week })).body.status).toBe('submitted');
    expect((await time('sup', 'GET', '/approvals')).body.timesheets.map((x: any) => x.memberId)).toContain(mid.gus);
    // BR-18: a week that is still running cannot be approved (new timers would change a locked week).
    expect((await time('sup', 'POST', '/timesheet/decide', { memberId: mid.gus, week: sheet.week, approve: true })).status).toBe(409);
    expect((await time('gus', 'POST', '/timesheet/submit', { week: '2999-01-04' })).status).toBe(400); // not started yet

    // Last week is over: move the entry there, submit and approve it.
    await h.deps.db.execute(sql`UPDATE time_entries SET started_at = started_at - interval '7 days', ended_at = ended_at - interval '7 days' WHERE id = ${e.id}`);
    const last = new Date(Date.parse(`${sheet.week}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
    expect((await time('gus', 'POST', '/timesheet/submit', { week: last })).body.status).toBe('submitted');
    expect((await time('sup', 'POST', '/timesheet/decide', { memberId: mid.gus, week: last, approve: true })).body.status).toBe('approved');

    expect((await time('sup', 'DELETE', `/entries/${e.id}`, { reason: 'Duplicate entry' })).status).toBe(409); // locked
    expect((await time('sup', 'POST', '/timesheet/reopen', { memberId: mid.gus, week: last, reason: 'Late correction' })).status).toBe(403);
    expect((await time('owner', 'POST', '/timesheet/reopen', { memberId: mid.gus, week: last, reason: 'Late correction' })).body.status).toBe('open');
    expect((await time('sup', 'DELETE', `/entries/${e.id}`, { reason: 'Duplicate entry' })).status).toBe(200);
    expect((await detail(t.taskId)).task.trackedSeconds).toBe(0);
  });

  it('per-person time on a task is hidden from people who do not manage it', async () => {
    await addMember('hal');
    await addMember('ivy');
    const t = await taskFor('hal');
    await h.call('PUT', `/o/acme/tasks/${t.taskId}/stages/${S('QA Testing')}/assignees`, { token: tok.sup, body: { assigneeIds: [mid.ivy] } });
    const asIvy = await detail(t.taskId, 'ivy');
    expect(asIvy.assignments.find((a: any) => a.assigneeId === mid.hal).trackedSeconds).toBeNull();
    expect(asIvy.assignments.find((a: any) => a.assigneeId === mid.ivy).trackedSeconds).toBe(0);
    expect((await detail(t.taskId)).assignments.every((a: any) => a.trackedSeconds !== null)).toBe(true);
  });
});
