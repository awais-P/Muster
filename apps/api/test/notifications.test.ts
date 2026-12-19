// Module 12 — notifications: who hears about what (FR-12.1), inbox (FR-12.2), preferences (FR-12.4), Do not disturb (FR-12.5).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rate-limit';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {};
let stages: { id: string; name: string }[] = [];
const S = (name: string) => stages.find((s) => s.name === name)!.id;

/** Org with a supervisor leading the ERP team: developer "dev", tester "qa", and "lee" (unique first name "Lee"). */
beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000);
  tok.owner = (await h.signup('owner@n.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, name, role] of [['sup', 'Sara Supervisor', 'supervisor'], ['dev', 'Dana Developer', 'member'], ['qa', 'Quinn Tester', 'member'], ['lee', 'Lee Chen', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@n.test`, name)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  const team = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  for (const k of ['dev', 'qa', 'lee']) await h.call('POST', `/o/acme/teams/${team}/members`, { token: tok.owner, body: { membershipId: mid[k] } });
  await h.call('POST', '/o/acme/projects', { token: tok.sup, body: { name: 'ERP', key: 'ERP', teamId: team } });
  stages = (await h.call('GET', '/o/acme/projects/ERP', { token: tok.sup })).body.stages;
});
afterAll(async () => { await h.close(); });

const inbox = async (who: string) => (await h.call('GET', '/o/acme/notifications', { token: tok[who] })).body;
const types = async (who: string) => (await inbox(who)).notifications.map((n: any) => n.type);
const assign = (taskId: string, stage: string, who: string[]) =>
  h.call('PUT', `/o/acme/tasks/${taskId}/stages/${S(stage)}/assignees`, { token: tok.sup, body: { assigneeIds: who.map((k) => mid[k]) } });
const newTask = async (title: string, priority = 'medium') => (await h.call('POST', '/o/acme/projects/ERP/tasks', { token: tok.sup, body: { title, priority } })).body.task;

describe('FR-12.1 who hears about what', () => {
  it('assignments, "your turn" when a task reaches your stage, and send-backs with the reason', async () => {
    const t = await newTask('Plot split');
    await assign(t.id, 'Development', ['dev']);
    await assign(t.id, 'Delivery', ['lee']);
    const first = (await inbox('dev')).notifications[0];
    expect(first).toMatchObject({ type: 'task_assigned', entityType: 'task', entityId: t.id, actorName: 'Sara Supervisor' });
    expect(first.payload).toMatchObject({ key: `ERP-${t.number}`, stage: 'Development', now: true });
    expect((await inbox('lee')).notifications[0].payload).toMatchObject({ stage: 'Delivery', now: false }); // assigned ahead of time

    await h.call('POST', `/o/acme/tasks/${t.id}/pass`, { token: tok.dev });
    const turn = (await inbox('lee')).notifications[0];
    expect(turn).toMatchObject({ type: 'task_assigned', actorName: 'Dana Developer' });
    expect(turn.payload.stage).toBe('Delivery');

    await h.call('POST', `/o/acme/tasks/${t.id}/send-back`, { token: tok.lee, body: { reason: 'Totals are wrong on page 2' } });
    const back = (await inbox('dev')).notifications[0];
    expect(back).toMatchObject({ type: 'task_sent_back' });
    expect(back.payload).toMatchObject({ stage: 'Development', reason: 'Totals are wrong on page 2' });
    expect(await types('sup')).not.toContain('task_sent_back'); // only the people whose turn it is
  });

  it('@mentions by full name or a unique first name; never the author', async () => {
    const t = await newTask('Mention test');
    await h.call('POST', `/o/acme/tasks/${t.id}/comments`, { token: tok.sup, body: { body: '@Quinn Tester and @lee, please look. @Sara is me.' } });
    expect((await inbox('qa')).notifications[0]).toMatchObject({ type: 'mention', entityId: t.id });
    expect((await inbox('qa')).notifications[0].payload.excerpt).toContain('please look');
    expect((await inbox('lee')).notifications[0].type).toBe('mention');
    expect(await types('sup')).not.toContain('mention');
    expect(await types('dev')).not.toContain('mention');
  });

  it('time requests go to the reviewer; the decision goes back to the requester', async () => {
    const t = await newTask('Time request test');
    await assign(t.id, 'Development', ['dev']);
    const start = new Date(Date.now() - 3 * 3600_000).toISOString(), end = new Date(Date.now() - 2 * 3600_000).toISOString();
    const req = (await h.call('POST', '/o/acme/time/requests', { token: tok.dev, body: { taskId: t.id, start, end, reason: 'Forgot the timer' } })).body.request;
    expect((await inbox('sup')).notifications[0]).toMatchObject({ type: 'time_request_new', entityId: req.id, actorName: 'Dana Developer' });
    await h.call('POST', `/o/acme/time/requests/${req.id}/decide`, { token: tok.sup, body: { approve: false, note: 'Not on this task' } });
    expect((await inbox('dev')).notifications[0]).toMatchObject({ type: 'time_request_reviewed' });
    expect((await inbox('dev')).notifications[0].payload).toMatchObject({ status: 'rejected', note: 'Not on this task' });
  });

  it('pushes a live event to the person after the change commits', async () => {
    h.deps.hub.sent.length = 0;
    const t = await newTask('Live push');
    await assign(t.id, 'Development', ['qa']);
    await new Promise((r) => setTimeout(r, 400));
    expect(h.deps.hub.sent.some((e) => e.event === 'notification:new' && e.to.includes(`user:${mid.qa}`))).toBe(true);
  });
});

describe('FR-12.2 inbox', () => {
  it('unread count, mark some read, mark all read; only your own', async () => {
    const before = (await h.call('GET', '/o/acme/notifications/unread', { token: tok.dev })).body.unread;
    expect(before).toBeGreaterThan(1);
    const list = (await inbox('dev')).notifications;
    const r = await h.call('POST', '/o/acme/notifications/read', { token: tok.dev, body: { ids: [list[0].id] } });
    expect(r.body.unread).toBe(before - 1);
    // Someone else's id is ignored.
    await h.call('POST', '/o/acme/notifications/read', { token: tok.qa, body: { ids: [list[1].id] } });
    expect((await h.call('GET', '/o/acme/notifications/unread', { token: tok.dev })).body.unread).toBe(before - 1);
    expect((await h.call('POST', '/o/acme/notifications/read', { token: tok.dev, body: { all: true } })).body.unread).toBe(0);
    expect((await h.call('POST', '/o/acme/notifications/read', { token: tok.dev, body: {} })).status).toBe(400);
  });
});

describe('FR-12.4 preferences', () => {
  it('a type can be switched off in-app, except assignments and send-backs', async () => {
    expect((await h.call('PUT', '/o/acme/notifications/prefs', { token: tok.lee, body: { type: 'task_assigned', inApp: false, email: false } })).status).toBe(400);
    expect((await h.call('PUT', '/o/acme/notifications/prefs', { token: tok.lee, body: { type: 'mention', inApp: false, email: false } })).status).toBe(200);
    const prefs = (await h.call('GET', '/o/acme/notifications/prefs', { token: tok.lee })).body.prefs;
    expect(prefs.find((p: any) => p.type === 'mention')).toMatchObject({ inApp: false });
    expect(prefs.find((p: any) => p.type === 'task_assigned')).toMatchObject({ inApp: true, locked: true });
    const n = (await inbox('lee')).notifications.length;
    const t = await newTask('Muted mention');
    await h.call('POST', `/o/acme/tasks/${t.id}/comments`, { token: tok.sup, body: { body: 'cc @Lee' } });
    expect((await inbox('lee')).notifications.length).toBe(n);
  });
});

describe('FR-12.5 Do not disturb', () => {
  it('holds notifications until DND ends; urgent assignments still come through', async () => {
    await h.call('PUT', '/o/acme/presence/status', { token: tok.qa, body: { dndMinutes: 60 } });
    const n = (await inbox('qa')).notifications.length;
    const t = await newTask('Held');
    await assign(t.id, 'Development', ['qa']);
    expect((await inbox('qa')).notifications.length).toBe(n); // held

    const urgent = await newTask('Server down', 'urgent');
    await assign(urgent.id, 'Development', ['qa']);
    expect((await inbox('qa')).notifications[0]).toMatchObject({ entityId: urgent.id }); // came through

    // DND ends: the held one shows up, ordered by when it was delivered.
    await h.call('PUT', '/o/acme/presence/status', { token: tok.qa, body: { dndMinutes: null } });
    expect((await inbox('qa')).notifications.some((x: any) => x.entityId === t.id)).toBe(true);
  });
});
