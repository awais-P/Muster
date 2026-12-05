import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let stages: { id: string; name: string }[] = [];
const S = (name: string) => stages.find((s) => s.name === name)!.id;

/** Org with an admin, supervisor "sup" (leads the team that owns ERP), developer "dev", testers "qa1" and "qa2". */
beforeAll(async () => {
  h = await setup();
  tok.owner = (await h.signup('owner@p.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, role] of [['sup', 'supervisor'], ['dev', 'member'], ['qa1', 'member'], ['qa2', 'member'], ['outsider', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@p.test`, `${key} Person`)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  const team = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  for (const k of ['dev', 'qa1', 'qa2']) await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.owner, body: { membershipId: mid[k] } });
  await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'ERP', key: 'ERP', teamId: team } });
  stages = (await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.stages;
});
afterAll(async () => { await h.close(); });

async function newTask(title: string) {
  const t = (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title } })).body.task;
  await assign(t.id, 'Development', ['dev']);
  await assign(t.id, 'Delivery', ['sup']);
  await assign(t.id, 'QA Testing', ['qa1', 'qa2']);
  await assign(t.id, 'Final Approval', ['sup']);
  return t.id as string;
}
const assign = (taskId: string, stage: string, who: string[], extra: object = {}) =>
  h.call('PUT', `/o/acme/tasks/${taskId}/stages/${S(stage)}/assignees`, { token: tok.sup, body: { assigneeIds: who.map((k) => mid[k]), ...extra } });
const act = (who: string, taskId: string, action: string, body?: object) => h.call('POST', `/o/acme/tasks/${taskId}/${action}`, { token: tok[who], body });
const detail = async (taskId: string) => (await h.call('GET', `/o/acme/tasks/${taskId}`, { token: tok.sup })).body;
const stageOf = async (taskId: string) => {
  const current = (await detail(taskId)).task.currentStageId;
  return stages.find((s) => s.id === current)!.name;
};

describe('FR-4.3 pass a stage', () => {
  it('the assignee passes; QA needs both testers; Bug Fix is skipped when no bugs; Final completes the task', async () => {
    const id = await newTask('Revise Deal');
    expect((await act('outsider', id, 'pass')).status).toBe(403); // not assigned, not a manager
    expect((await act('dev', id, 'pass')).body).toMatchObject({ advanced: true });
    expect(await stageOf(id)).toBe('Delivery');
    await act('sup', id, 'pass');
    expect(await stageOf(id)).toBe('QA Testing');

    const first = await act('qa1', id, 'pass');
    expect(first.body).toMatchObject({ advanced: false, passes: 1, required: 2 });
    expect(await stageOf(id)).toBe('QA Testing');
    await act('qa2', id, 'pass');
    expect(await stageOf(id)).toBe('Final Approval'); // Bug Fix skipped automatically

    const done = await act('sup', id, 'pass');
    expect(done.body).toMatchObject({ status: 'done' });
    const d = await detail(id);
    expect(d.task.status).toBe('done');
    expect(d.task.completedAt).not.toBeNull();
    expect(d.transitions.map((t: any) => t.kind)).toEqual(['advance', 'advance', 'advance', 'skip', 'advance', 'complete']);
    expect((await act('dev', id, 'pass')).status).toBe(400); // done tasks cannot move
  });

  it('a supervisor can pass a stage nobody is assigned to', async () => {
    const t = (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: 'Unassigned task' } })).body.task;
    expect((await act('dev', t.id, 'pass')).status).toBe(403);
    expect((await act('sup', t.id, 'pass')).body.advanced).toBe(true);
    expect(await stageOf(t.id)).toBe('Delivery');
  });
});

describe('FR-4.4 send back', () => {
  it('needs a reason, goes back to Development in a new round with the same developer, then QA runs a fresh round', async () => {
    const id = await newTask('Plot Token');
    await act('dev', id, 'pass');
    await act('sup', id, 'pass');
    await act('qa1', id, 'pass');
    expect((await act('qa2', id, 'send-back', {})).status).toBe(400);
    const back = await act('qa2', id, 'send-back', { reason: 'Totals are wrong on the receipt' });
    expect(back.status).toBe(200);

    let d = await detail(id);
    expect(stages.find((s) => s.id === d.task.currentStageId)!.name).toBe('Development');
    expect(d.task.sendBackCount).toBe(1);
    const dev = d.assignments.filter((a: any) => a.stageId === S('Development'));
    expect(dev.map((a: any) => [a.round, a.status])).toEqual([[1, 'passed'], [2, 'pending']]);
    expect(d.transitions.at(-1)).toMatchObject({ kind: 'send_back', reason: 'Totals are wrong on the receipt' });

    // My tasks follows the work: the developer has it again, the testers do not.
    expect((await h.call('GET', '/o/acme/my-tasks', { token: tok.dev })).body.tasks.map((t: any) => t.title)).toContain('Plot Token');
    expect((await h.call('GET', '/o/acme/my-tasks', { token: tok.qa1 })).body.tasks.map((t: any) => t.title)).not.toContain('Plot Token');

    await act('dev', id, 'pass');
    await act('sup', id, 'pass');
    d = await detail(id);
    const qa = d.assignments.filter((a: any) => a.stageId === S('QA Testing'));
    expect(qa.filter((a: any) => a.round === 2).map((a: any) => a.status)).toEqual(['pending', 'pending']); // both testers again
    expect((await act('qa1', id, 'pass')).body).toMatchObject({ passes: 1, required: 2 }); // the old pass does not count
  });

  it('cannot send back from a stage that does not allow it, or to a later stage', async () => {
    const id = await newTask('Quotation');
    expect((await act('dev', id, 'send-back', { reason: 'nothing to go back to' })).status).toBe(400); // Development cannot send back
    await act('dev', id, 'pass');
    expect((await act('sup', id, 'send-back', { reason: 'wrong way', toStageId: S('Final Approval') })).status).toBe(400);
  });
});

describe('FR-4.6 separation of duties', () => {
  it('the developer cannot also be a tester unless a manager gives a reason', async () => {
    const t = (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title: 'Plot Split' } })).body.task;
    await assign(t.id, 'Development', ['dev']);
    const clash = await assign(t.id, 'QA Testing', ['dev', 'qa1']);
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe('SEPARATION_OF_DUTIES');
    expect((await assign(t.id, 'QA Testing', ['dev', 'qa1'], { overrideReason: 'Only two people on the team this week' })).status).toBe(200);
  });
});

describe('FR-4.7 skip, cancel, reopen', () => {
  it('only managers skip (with a reason); cancel and reopen are recorded', async () => {
    const id = await newTask('Create Deal');
    expect((await act('dev', id, 'skip', { reason: 'not needed' })).status).toBe(403);
    expect((await act('sup', id, 'skip', { reason: 'Already reviewed in the client call' })).body.advanced).toBe(true);
    expect(await stageOf(id)).toBe('Delivery');
    expect((await act('sup', id, 'cancel', { reason: 'Client dropped the feature' })).body.status).toBe('cancelled');
    expect((await act('sup', id, 'pass')).status).toBe(400);
    const re = await act('sup', id, 'reopen', { reason: 'Client asked again' });
    expect(re.body).toMatchObject({ status: 'open' });
    expect(await stageOf(id)).toBe('Delivery');
    expect((await detail(id)).transitions.map((t: any) => t.kind)).toEqual(['skip', 'cancel', 'reopen']);
  });
});

describe('FR-4.1 / 4.2 / 4.9 pipeline editor', () => {
  let pipelineId = '';
  it('copies a pipeline; Members cannot', async () => {
    expect((await h.call('POST', '/o/acme/pipelines', { token: tok.dev, body: { name: 'Mine' } })).status).toBe(403);
    const r = await h.call('POST', '/o/acme/pipelines', { token: tok.sup, body: { name: 'Hotfix flow' } });
    expect(r.status).toBe(201);
    pipelineId = r.body.pipeline.id;
    const list = (await h.call('GET', '/o/acme/pipelines', { token: tok.sup })).body.pipelines;
    const mine = list.find((p: any) => p.id === pipelineId);
    expect(mine.stages).toHaveLength(6);
    expect(mine.editable).toBe(true);
    expect(list.find((p: any) => p.name === 'Software QA').editable).toBe(false); // templates: Admins only
  });

  it('saves stages: rename, reorder, add, remove; validates the Done rule', async () => {
    const current = (await h.call('GET', '/o/acme/pipelines', { token: tok.sup })).body.pipelines.find((p: any) => p.id === pipelineId).stages;
    const keep = (name: string, over: object = {}) => {
      const s = current.find((x: any) => x.name === name);
      return { id: s.id, name: s.name, kind: s.kind, requiredPasses: s.requiredPasses, sendBackToIndex: null, defaultAssigneeId: null, separateDuties: s.separateDuties, blockOnOpenBugs: false, skipWhenNoBugs: false, color: s.color, ...over };
    };
    const body = { stages: [
      keep('Development', { name: 'Fix' }),
      { name: 'Smoke test', kind: 'qa', requiredPasses: 1, sendBackToIndex: 0, defaultAssigneeId: mid.qa1, separateDuties: true, blockOnOpenBugs: false, skipWhenNoBugs: false, color: '#f59e0b' },
      keep('Done'),
    ] };
    const r = await h.call('PUT', `/o/acme/pipelines/${pipelineId}/stages`, { token: tok.sup, body });
    expect(r.status).toBe(200);
    expect(r.body.stages.map((s: any) => s.name)).toEqual(['Fix', 'Smoke test', 'Done']);
    expect(r.body.stages[1]).toMatchObject({ canSendBack: true, sendBackToId: r.body.stages[0].id, defaultAssigneeId: mid.qa1 });

    const noDone = { stages: [keep('Development'), keep('Delivery')] };
    expect((await h.call('PUT', `/o/acme/pipelines/${pipelineId}/stages`, { token: tok.sup, body: noDone })).status).toBe(400);
    expect((await h.call('PUT', `/o/acme/pipelines/${pipelineId}/stages`, { token: tok.dev, body })).status).toBe(403);
  });

  it('will not remove a stage that has tasks in it', async () => {
    const erp = (await h.call('GET', '/o/acme/pipelines', { token: tok.owner })).body.pipelines.find((p: any) => p.name === 'Software QA');
    const body = { stages: erp.stages.filter((s: any) => s.name !== 'Delivery').map((s: any) => ({
      id: s.id, name: s.name, kind: s.kind, requiredPasses: s.requiredPasses, sendBackToIndex: null, defaultAssigneeId: null,
      separateDuties: s.separateDuties, blockOnOpenBugs: s.blockOnOpenBugs, skipWhenNoBugs: s.skipWhenNoBugs, color: s.color,
    })) };
    const r = await h.call('PUT', `/o/acme/pipelines/${erp.id}/stages`, { token: tok.owner, body });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/Delivery/);
  });

  it('a new task in a project using the edited pipeline gets the default assignee', async () => {
    await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'Hotfixes', key: 'HF', pipelineId } });
    const t = (await h.call('POST', '/o/acme/projects/HF/tasks', { token: tok.sup, body: { title: 'Crash on login' } })).body.task;
    await h.call('POST', `/o/acme/tasks/${t.id}/pass`, { token: tok.sup });
    const d = (await h.call('GET', `/o/acme/tasks/${t.id}`, { token: tok.sup })).body;
    expect(d.assignments.find((a: any) => a.stageId === d.task.currentStageId).assigneeId).toBe(mid.qa1);
  });
});
