import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let teamId = '';
let otherTeamId = '';

/**
 * Org "acme": owner, admin, sup (leads ERP Team with dev + dev2), sup2 (leads QA Team), dev3 (no team).
 */
beforeAll(async () => {
  h = await setup();
  tok.owner = (await h.signup('owner@w.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, role] of [['admin', 'admin'], ['sup', 'supervisor'], ['sup2', 'supervisor'], ['dev', 'member'], ['dev2', 'member'], ['dev3', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@w.test`, `${key} Person`)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  teamId = (await h.call('POST', '/o/acme/teams', { token: tok.admin, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  for (const k of ['dev', 'dev2']) await h.call('POST', `/o/acme/teams/${teamId}/members`, { token: tok.admin, body: { membershipId: mid[k] } });
  otherTeamId = (await h.call('POST', '/o/acme/teams', { token: tok.admin, body: { name: 'QA Team', leadId: mid.sup2 } })).body.team.id;
});
afterAll(async () => { await h.close(); });

let stages: { id: string; name: string; kind: string; requiredPasses: number }[] = [];

describe('pipelines (foundation for Module 4)', () => {
  it('every organization gets the Software QA (default) and Simple templates', async () => {
    const r = await h.call('GET', '/o/acme/pipelines', { token: tok.dev });
    expect(r.body.pipelines.map((p: any) => p.name).sort()).toEqual(['Simple', 'Software QA']);
    const qa = r.body.pipelines.find((p: any) => p.isDefault);
    expect(qa.stages.map((s: any) => s.name)).toEqual(['Development', 'Delivery', 'QA Testing', 'Bug Fix', 'Final Approval', 'Done']);
    expect(qa.stages.find((s: any) => s.name === 'QA Testing').requiredPasses).toBe(2);
    // Calling again does not duplicate them.
    expect((await h.call('GET', '/o/acme/pipelines', { token: tok.owner })).body.pipelines).toHaveLength(2);
  });
});

describe('FR-3.1 / FR-3.2 projects and sections', () => {
  it('Supervisors create projects for teams they lead; Members cannot', async () => {
    const r = await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'Real Estate ERP', key: 'erp', teamId } });
    expect(r.status).toBe(201);
    expect(r.body.project.key).toBe('ERP');
    expect((await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'QA Tools', key: 'QAT', teamId: otherTeamId } })).status).toBe(403);
    expect((await h.call('POST', '/o/acme/projects', { token: tok.dev, body: { name: 'Mine', key: 'MINE' } })).status).toBe(403);
    expect((await h.call('POST', '/o/acme/projects', { token: tok.admin, body: { name: 'Dup', key: 'ERP' } })).status).toBe(409);
    expect((await h.call('POST', '/o/acme/projects', { token: tok.admin, body: { name: 'Bad key', key: '1X' } })).status).toBe(400);
    const one = await h.call('GET', '/o/acme/projects/erp', { token: tok.dev });
    stages = one.body.stages;
    expect(stages).toHaveLength(6);
    expect(one.body.project.manageable).toBe(false);
  });

  it('sections: create, unique names, rename, delete keeps tasks', async () => {
    const s = await h.call('POST', '/o/acme/projects/ERP/sections', { token: tok.sup, body: { name: 'Sales' } });
    expect(s.status).toBe(201);
    expect((await h.call('POST', '/o/acme/projects/ERP/sections', { token: tok.sup, body: { name: 'sales' } })).status).toBe(409);
    expect((await h.call('POST', '/o/acme/projects/ERP/sections', { token: tok.sup2, body: { name: 'X' } })).status).toBe(403);
    const tmp = await h.call('POST', '/o/acme/projects/ERP/sections', { token: tok.sup, body: { name: 'Temp' } });
    const t = await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: 'Moves to no section', sectionId: tmp.body.section.id } });
    expect((await h.call('DELETE', `/o/acme/projects/ERP/sections/${tmp.body.section.id}`, { token: tok.sup })).status).toBe(200);
    expect((await h.call('GET', `/o/acme/tasks/${t.body.task.id}`, { token: tok.sup })).body.task.sectionId).toBeNull();
  });
});

describe('FR-3.3 tasks', () => {
  it('numbers tasks per project, atomically, starting in the first stage', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) =>
      h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: `Parallel task ${i}` } })));
    const numbers = results.map((r) => r.body.task.number);
    expect(new Set(numbers).size).toBe(5);
    expect(results[0]!.body.task.currentStageId).toBe(stages[0]!.id);
  });

  it('only people who manage the project can create or edit tasks', async () => {
    expect((await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.dev, body: { title: 'Nope' } })).status).toBe(403);
    expect((await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup2, body: { title: 'Nope' } })).status).toBe(403);
    expect((await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: 'ab' } })).status).toBe(400);
  });

  it('rejects stale edits (optimistic locking)', async () => {
    const t = (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: 'Revise Deal', externalRef: '52448', priority: 'high' } })).body.task;
    const ok = await h.call('PATCH', `/o/acme/tasks/${t.id}`, { token: tok.sup, body: { version: t.version, priority: 'urgent' } });
    expect(ok.status).toBe(200);
    expect(ok.body.task.version).toBe(t.version + 1);
    const stale = await h.call('PATCH', `/o/acme/tasks/${t.id}`, { token: tok.admin, body: { version: t.version, title: 'Overwrite' } });
    expect(stale.status).toBe(409);
  });
});

describe('FR-3.7 search and filters', () => {
  beforeAll(async () => {
    await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: 'Invoice export to PDF', priority: 'low' } });
  });
  const list = (query: string) => h.call('GET', `/o/acme/projects/ERP/tasks${query}`, { token: tok.dev });

  it('prefix search over title words', async () => {
    const r = await list('?q=invo');
    expect(r.body.tasks.map((t: any) => t.title)).toEqual(['Invoice export to PDF']);
  });
  it('by task number and client reference', async () => {
    expect((await list('?q=ERP-2')).body.tasks.map((t: any) => t.number)).toEqual([2]);
    expect((await list('?q=52448')).body.tasks.map((t: any) => t.title)).toEqual(['Revise Deal']);
  });
  it('filters by priority', async () => {
    expect((await list('?priority=urgent')).body.tasks.map((t: any) => t.title)).toEqual(['Revise Deal']);
  });
});

describe('FR-3.4 assignment per stage (BR-1)', () => {
  let taskId = '';
  beforeAll(async () => {
    taskId = (await h.call('GET', '/o/acme/projects/ERP/tasks?q=52448', { token: tok.sup })).body.tasks[0].id;
  });
  const assign = (who: string, stage: number, ids: string[]) =>
    h.call('PUT', `/o/acme/tasks/${taskId}/stages/${stages[stage]!.id}/assignees`, { token: tok[who], body: { assigneeIds: ids } });

  it('Supervisors assign people in their scope only', async () => {
    expect((await assign('sup', 0, [mid.dev!])).status).toBe(200);
    expect((await assign('sup', 2, [mid.dev2!, mid.dev3!])).status).toBe(403); // dev3 is outside sup's scope
    expect((await assign('sup', 2, [mid.dev2!])).status).toBe(200);
    expect((await assign('admin', 2, [mid.dev2!, mid.dev3!])).status).toBe(200); // Admins: whole org
  });

  it('replaces the set, refuses the done stage and non-members', async () => {
    expect((await assign('sup', 0, [mid.dev2!])).body).toEqual({ added: 1, removed: 1 });
    expect((await assign('sup', 5, [mid.dev!])).status).toBe(400);
    expect((await assign('dev', 0, [mid.dev!])).status).toBe(403);
  });

  it('My tasks shows only work waiting in the current stage', async () => {
    const dev2 = await h.call('GET', '/o/acme/my-tasks', { token: tok.dev2 });
    expect(dev2.body.tasks.map((t: any) => `${t.projectKey}-${t.number}`)).toHaveLength(1); // Development stage only; QA is not current yet
    expect(dev2.body.tasks[0]).toMatchObject({ title: 'Revise Deal', stageName: 'Development' });
    expect((await h.call('GET', '/o/acme/my-tasks', { token: tok.dev3 })).body.tasks).toHaveLength(0);
  });

  it('task detail returns stages, assignments and the manageable flag', async () => {
    const r = await h.call('GET', `/o/acme/tasks/${taskId}`, { token: tok.dev });
    expect(r.body.stages).toHaveLength(6);
    expect(r.body.assignments.length).toBe(3);
    expect(r.body.manageable).toBe(false);
    expect(r.body.task.search).toBeUndefined();
  });

  it('filters the list by assignee', async () => {
    const r = await h.call('GET', `/o/acme/projects/ERP/tasks?assigneeId=${mid.dev3}`, { token: tok.dev });
    expect(r.body.tasks.map((t: any) => t.title)).toEqual(['Revise Deal']);
  });
});

describe('FR-3.9 comments', () => {
  it('anyone in the org comments; only the author or an Admin deletes', async () => {
    const t = (await h.call('GET', '/o/acme/projects/ERP/tasks?q=invoice', { token: tok.dev })).body.tasks[0];
    const c1 = await h.call('POST', `/o/acme/tasks/${t.id}/comments`, { token: tok.dev, body: { body: 'Working on the PDF layout' } });
    expect(c1.status).toBe(201);
    expect((await h.call('DELETE', `/o/acme/tasks/${t.id}/comments/${c1.body.comment.id}`, { token: tok.dev2 })).status).toBe(403);
    expect((await h.call('DELETE', `/o/acme/tasks/${t.id}/comments/${c1.body.comment.id}`, { token: tok.admin })).status).toBe(200);
    expect((await h.call('GET', `/o/acme/tasks/${t.id}`, { token: tok.dev })).body.comments).toHaveLength(0);
  });
});

describe('checklist', () => {
  it('marks "create a project" and "assign the first task" done', async () => {
    const items = (await h.call('GET', '/o/acme', { token: tok.owner })).body.checklist.items;
    expect(items.find((i: any) => i.key === 'project')).toMatchObject({ done: true, available: true });
    expect(items.find((i: any) => i.key === 'assign')).toMatchObject({ done: true, available: true });
  });
});
