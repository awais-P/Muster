import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rate-limit';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let stages: { id: string; name: string }[] = [];
const S = (name: string) => stages.find((s) => s.name === name)!.id;

/** Org with a supervisor leading the ERP team: developer "dev", testers "qa1"/"qa2", and "outsider" (in the org, not on tasks). */
beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000);
  tok.owner = (await h.signup('owner@b.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, role] of [['sup', 'supervisor'], ['dev', 'member'], ['qa1', 'member'], ['qa2', 'member'], ['outsider', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@b.test`, `${key} Person`)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  const team = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  for (const k of ['dev', 'qa1', 'qa2']) await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.owner, body: { membershipId: mid[k] } });
  await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'ERP', key: 'ERP', teamId: team } });
  stages = (await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.stages;
});
afterAll(async () => { await h.close(); });

const assign = (taskId: string, stage: string, who: string[]) =>
  h.call('PUT', `/o/acme/tasks/${taskId}/stages/${S(stage)}/assignees`, { token: tok.sup, body: { assigneeIds: who.map((k) => mid[k]) } });
const act = (who: string, taskId: string, action: string, body?: object) => h.call('POST', `/o/acme/tasks/${taskId}/${action}`, { token: tok[who], body });
const bug = (who: string, method: string, path: string, body?: object) => h.call(method, `/o/acme/bugs${path}`, { token: tok[who], body });
const detail = async (taskId: string, who = 'sup') => (await h.call('GET', `/o/acme/tasks/${taskId}`, { token: tok[who] })).body;
const stageName = async (taskId: string) => { const d = await detail(taskId); return stages.find((s) => s.id === d.task.currentStageId)!.name; };

/** A task taken to QA Testing: dev on Development, sup on Delivery and Final, qa1 + qa2 testing. */
async function taskInQa(title: string) {
  const t = (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title } })).body.task;
  await assign(t.id, 'Development', ['dev']);
  await assign(t.id, 'Delivery', ['sup']);
  await assign(t.id, 'QA Testing', ['qa1', 'qa2']);
  await assign(t.id, 'Final Approval', ['sup']);
  await act('dev', t.id, 'pass');
  await act('sup', t.id, 'pass');
  expect(await stageName(t.id)).toBe('QA Testing');
  return t.id as string;
}
const raise = (who: string, taskId: string, extra: object = {}) =>
  bug(who, 'POST', '', { taskId, title: 'Total is wrong on invoice', steps: '1. Open invoice\n2. Add a line', severity: 'high', ...extra });

describe('FR-6.1 / 6.2 raise a bug', () => {
  it('testers and supervisors can raise; numbers are per organization; the developer is the default fixer', async () => {
    const id = await taskInQa('Invoice totals');
    expect((await raise('outsider', id)).status).toBe(403);
    expect((await raise('dev', id)).status).toBe(403); // the developer did not test it

    const first = await raise('qa1', id);
    expect(first.status).toBe(201);
    expect(first.body.bug).toMatchObject({ number: 1, status: 'open', severity: 'high', assignedTo: mid.dev, raisedBy: mid.qa1, foundInStageId: S('QA Testing'), attribution: 'pending' });
    const second = await raise('sup', id, { title: 'Rounding error', severity: 'low', assignedTo: mid.qa2 }); // a supervisor may pick the fixer
    expect(second.body.bug).toMatchObject({ number: 2, assignedTo: mid.qa2 });
    expect((await raise('qa1', id, { assignedTo: mid.qa2 })).body.bug.assignedTo).toBe(mid.dev); // testers cannot

    const d = await detail(id, 'qa2');
    expect(d.bugs.map((b: any) => b.number)).toEqual([1, 2, 3]);
    expect(d.canRaiseBug).toBe(true);
    expect((await detail(id, 'outsider')).bugs).toEqual([]);
    const rows = (await h.call('GET', '/o/acme/projects/ERP/tasks', { token: tok.outsider })).body.tasks;
    expect(rows.find((t: any) => t.id === id).openBugs).toBe(3); // counts on every row, even without the list
  });
});

describe('FR-6.6 Bug Fix stage and the open-bug gate', () => {
  it('QA with open bugs goes to Bug Fix; the task waits until fixes are verified, then moves on by itself', async () => {
    const id = await taskInQa('Stock transfer');
    const b = (await raise('qa1', id)).body.bug;
    await act('qa1', id, 'pass');
    await act('qa2', id, 'pass');
    expect(await stageName(id)).toBe('Bug Fix'); // not skipped: a bug is open
    const fixRow = (await detail(id)).assignments.find((a: any) => a.stageId === S('Bug Fix'));
    expect(fixRow.assigneeId).toBe(mid.dev); // the fixer works the Bug Fix stage

    expect((await bug('qa1', 'POST', `/${b.id}/fix`)).status).toBe(403);
    expect((await bug('dev', 'POST', `/${b.id}/start`)).body.bug.status).toBe('in_progress');
    expect((await bug('dev', 'POST', `/${b.id}/fix`)).body.bug.status).toBe('fixed');

    const passed = await act('dev', id, 'pass'); // fixed but not verified yet: held before Final Approval
    expect(passed.body).toMatchObject({ advanced: false, status: 'blocked', blockedBy: 1 });
    expect((await detail(id)).task.status).toBe('blocked');

    expect((await bug('dev', 'POST', `/${b.id}/verify`)).status).toBe(403); // never verify your own fix
    const verified = await bug('qa1', 'POST', `/${b.id}/verify`);
    expect(verified.body).toMatchObject({ bug: { status: 'verified' }, taskMoved: true });
    expect(await stageName(id)).toBe('Final Approval');
  });

  it('Final Approval cannot pass while a bug is open', async () => {
    const id = await taskInQa('Plot booking');
    await act('qa1', id, 'pass');
    await act('qa2', id, 'pass');
    expect(await stageName(id)).toBe('Final Approval'); // no bugs: Bug Fix skipped
    const b = (await raise('sup', id)).body.bug;
    const refused = await act('sup', id, 'pass');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('OPEN_BUGS');
    await bug('sup', 'POST', `/${b.id}/close`, { reason: 'wont_fix' });
    expect((await act('sup', id, 'pass')).body.status).toBe('done');
  });
});

describe('FR-6.3 / 6.4 lifecycle and close reasons', () => {
  it('reopen counts, close needs a reason, duplicates point at the original', async () => {
    const id = await taskInQa('Receipts');
    const a = (await raise('qa1', id)).body.bug;
    const dup = (await raise('qa2', id, { title: 'Same total problem' })).body.bug;

    await bug('dev', 'POST', `/${a.id}/fix`);
    expect((await bug('qa2', 'POST', `/${a.id}/reopen`, { reason: 'x' })).status).toBe(400);
    const reopened = await bug('qa2', 'POST', `/${a.id}/reopen`, { reason: 'Still wrong with discounts' });
    expect(reopened.body.bug).toMatchObject({ status: 'reopened', reopenCount: 1, resolvedAt: null });
    expect((await bug('qa1', 'POST', `/${a.id}/verify`)).status).toBe(403); // only fixed bugs can be verified

    expect((await bug('dev', 'POST', `/${dup.id}/close`, { reason: 'duplicate', duplicateOfNumber: a.number })).status).toBe(403); // fixer cannot close
    expect((await bug('qa2', 'POST', `/${dup.id}/close`, { reason: 'duplicate' })).status).toBe(400);
    expect((await bug('qa2', 'POST', `/${dup.id}/close`, { reason: 'duplicate', duplicateOfNumber: 9999 })).status).toBe(400);
    const closed = await bug('qa2', 'POST', `/${dup.id}/close`, { reason: 'duplicate', duplicateOfNumber: a.number });
    expect(closed.body.bug).toMatchObject({ status: 'closed', closeReason: 'duplicate', duplicateOfId: a.id });
    const view = (await bug('qa2', 'GET', `/${dup.id}`)).body;
    expect(view.duplicateOf.number).toBe(a.number);
    expect(view.can).toMatchObject({ close: false, reopen: false, edit: false });
    expect((await bug('qa2', 'POST', `/${dup.id}/reopen`, { reason: 'Not a duplicate' })).status).toBe(403); // closed is final
  });
});

describe('FR-6.5 attribution', () => {
  it('a supervisor attributes, the member disputes, the supervisor confirms', async () => {
    const id = await taskInQa('Ledger');
    const b = (await raise('qa1', id)).body.bug;
    expect((await bug('qa1', 'PUT', `/${b.id}/attribution`, { responsibleId: mid.dev, attribution: 'pending' })).status).toBe(403);
    expect((await bug('sup', 'PUT', `/${b.id}/attribution`, { responsibleId: mid.dev, attribution: 'pending' })).body.bug).toMatchObject({ responsibleId: mid.dev, attribution: 'pending' });
    expect((await bug('qa1', 'POST', `/${b.id}/dispute`, { note: 'Not mine' })).status).toBe(403);
    const disputed = await bug('dev', 'POST', `/${b.id}/dispute`, { note: 'The spec changed after I delivered' });
    expect(disputed.body.bug).toMatchObject({ attribution: 'disputed', attributionNote: 'The spec changed after I delivered' });
    expect((await bug('sup', 'PUT', `/${b.id}/attribution`, { responsibleId: mid.dev, attribution: 'confirmed' })).body.bug.attribution).toBe('confirmed');
    expect((await bug('sup', 'PUT', `/${b.id}/attribution`, { responsibleId: null, attribution: 'none' })).body.bug).toMatchObject({ responsibleId: null, attribution: 'none' });
  });
});

describe('FR-6.7 bug list', () => {
  it('filters, and members only see bugs on tasks they are part of', async () => {
    const all = (await bug('sup', 'GET', '')).body.bugs;
    expect(all.length).toBeGreaterThan(5);
    expect(all[0].severity).toBe('high'); // most severe first
    const active = (await bug('sup', 'GET', '?status=active&severity=high')).body.bugs;
    expect(active.every((b: any) => b.severity === 'high' && !['verified', 'closed'].includes(b.status))).toBe(true);
    expect((await bug('sup', 'GET', `?assigneeId=${mid.qa2}`)).body.bugs.every((b: any) => b.assignedTo === mid.qa2)).toBe(true);
    expect((await bug('sup', 'GET', '?q=BTR-1')).body.bugs.map((b: any) => b.number)).toEqual([1]);
    expect((await bug('owner', 'GET', '?projectKey=erp')).body.bugs.length).toBe(all.length);

    expect((await bug('outsider', 'GET', '')).body.bugs).toEqual([]);
    expect((await bug('outsider', 'GET', `/${all[0].id}`)).status).toBe(404);
    expect((await bug('dev', 'GET', '')).body.bugs.length).toBe(all.length); // dev is on every task
  });
});
