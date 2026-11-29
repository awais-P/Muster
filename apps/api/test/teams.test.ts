import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid: Record<string, string> = {}; // membership ids by email prefix

/** Owner creates "acme"; everyone else joins through a link invite with the given role. */
beforeAll(async () => {
  h = await setup();
  tok.owner = (await h.signup('owner@t.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  const people = [['admin', 'admin'], ['admin2', 'admin'], ['sup', 'supervisor'], ['sup2', 'supervisor'], ['dev', 'member'], ['dev2', 'member'], ['dev3', 'member']] as const;
  for (const [key, role] of people) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@t.test`, `${key} User`)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  const list = await h.call('GET', '/o/acme/members', { token: tok.owner });
  for (const m of list.body.members) mid[m.email.split('@')[0]] = m.id;
});
afterAll(async () => { await h.close(); });

const patch = (who: string, target: string, body: object) => h.call('PATCH', `/o/acme/members/${mid[target]}`, { token: tok[who], body });
const key = (m: { email: string }) => m.email.split('@')[0];

describe('FR-2.2 roles', () => {
  it('lists members with manageable flags; Members can manage nobody', async () => {
    const asAdmin = await h.call('GET', '/o/acme/members', { token: tok.admin });
    const byKey = Object.fromEntries(asAdmin.body.members.map((m: any) => [key(m), m]));
    expect(byKey.owner.manageable).toBe(false);
    expect(byKey.admin2.manageable).toBe(false); // admins cannot manage admins
    expect(byKey.sup.manageable).toBe(true);
    const asDev = await h.call('GET', '/o/acme/members', { token: tok.dev });
    expect(asDev.body.members.some((m: any) => m.manageable)).toBe(false);
  });

  it('Admins change Supervisors/Members but not the Owner or other Admins', async () => {
    expect((await patch('admin', 'dev3', { role: 'supervisor' })).status).toBe(200);
    expect((await patch('admin', 'dev3', { role: 'member' })).status).toBe(200);
    expect((await patch('admin', 'admin2', { role: 'member' })).status).toBe(403);
    expect((await patch('admin', 'owner', { jobTitle: 'CEO' })).status).toBe(403);
    expect((await patch('owner', 'admin2', { role: 'supervisor' })).status).toBe(200);
    expect((await patch('owner', 'admin2', { role: 'admin' })).status).toBe(200);
  });

  it('Members and Supervisors cannot change roles; nobody can grant Owner', async () => {
    expect((await patch('sup', 'dev', { role: 'supervisor' })).status).toBe(403);
    expect((await patch('dev', 'dev2', { jobTitle: 'x' })).status).toBe(403);
    expect((await patch('owner', 'dev', { role: 'owner' })).status).toBe(400);
  });
});

describe('FR-2.4 reporting lines', () => {
  it('sets a manager who must be a Supervisor or above', async () => {
    expect((await patch('admin', 'dev', { reportsToId: mid.sup })).status).toBe(200);
    expect((await patch('admin', 'dev2', { reportsToId: mid.dev })).status).toBe(400);
  });

  it('rejects reporting loops', async () => {
    expect((await patch('owner', 'sup2', { reportsToId: mid.sup })).status).toBe(200); // sup2 → sup
    const loop = await patch('owner', 'sup', { reportsToId: mid.sup2 }); // sup → sup2 would loop
    expect(loop.status).toBe(400);
    expect(loop.body.error.fields.reportsToId).toBe('Creates a loop');
    expect((await patch('owner', 'sup', { reportsToId: mid.sup })).status).toBe(400); // self
  });

  it('will not demote a Supervisor who still has reports', async () => {
    const r = await patch('owner', 'sup', { role: 'member' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/direct report/);
  });
});

describe('FR-2.3 teams and FR-2.5 scope', () => {
  let teamId = '';
  it('Admins create teams; names are unique; the lead must be a Supervisor', async () => {
    const r = await h.call('POST', '/o/acme/teams', { token: tok.admin, body: { name: 'ERP Team', leadId: mid.sup2 } });
    expect(r.status).toBe(201);
    teamId = r.body.team.id;
    expect((await h.call('POST', '/o/acme/teams', { token: tok.admin, body: { name: 'erp team' } })).status).toBe(409);
    expect((await h.call('POST', '/o/acme/teams', { token: tok.admin, body: { name: 'QA', leadId: mid.dev } })).status).toBe(400);
    expect((await h.call('POST', '/o/acme/teams', { token: tok.sup, body: { name: 'Mine' } })).status).toBe(403);
  });

  it('the team lead manages its members; other supervisors cannot', async () => {
    expect((await h.call('POST', `/o/acme/teams/${teamId}/members`, { token: tok.sup2, body: { membershipId: mid.dev2 } })).status).toBe(201);
    expect((await h.call('POST', `/o/acme/teams/${teamId}/members`, { token: tok.sup, body: { membershipId: mid.dev3 } })).status).toBe(403);
    const teams = await h.call('GET', '/o/acme/teams', { token: tok.dev });
    expect(teams.body.teams[0].members.map((m: any) => m.membershipId).sort()).toEqual([mid.dev2, mid.sup2].sort());
    expect((await h.call('DELETE', `/o/acme/teams/${teamId}/members/${mid.sup2}`, { token: tok.admin })).status).toBe(400); // the lead
  });

  it('scope = reporting subtree + members of teams led', async () => {
    // dev → sup and sup2 → sup, so sup's scope is { dev, sup2 }.
    const asSup = await h.call('GET', '/o/acme/members', { token: tok.sup });
    expect(asSup.body.members.filter((m: any) => m.inScope).map(key).sort()).toEqual(['dev', 'sup2']);
    // sup2 leads ERP Team (dev2) and has no reports.
    const asSup2 = await h.call('GET', '/o/acme/members', { token: tok.sup2 });
    expect(asSup2.body.members.filter((m: any) => m.inScope).map(key)).toEqual(['dev2']);
  });

  it('marks the checklist team step done', async () => {
    const home = await h.call('GET', '/o/acme', { token: tok.owner });
    expect(home.body.checklist.items.find((i: any) => i.key === 'team')).toMatchObject({ done: true, available: true });
  });

  it('invites straight into a team; supervisors only into teams they lead', async () => {
    expect((await h.call('POST', '/o/acme/invitations', { token: tok.sup, body: { kind: 'link', role: 'member', teamId } })).status).toBe(403);
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.sup2, body: { kind: 'link', role: 'member', teamId } });
    expect(inv.status).toBe(201);
    const t = h.tokenFrom(inv.body.link);
    expect((await h.call('GET', `/invitations/${t}`)).body.invitation.teamName).toBe('ERP Team');
    const newbie = await h.signup('newbie@t.test', 'New Bie');
    await h.call('POST', `/invitations/${t}/accept`, { token: newbie.token });
    const teams = await h.call('GET', '/o/acme/teams', { token: tok.owner });
    expect(teams.body.teams[0].members.map((m: any) => m.fullName)).toContain('New Bie');
  });
});

describe('FR-2.7 suspend / remove and FR-2.1 ownership', () => {
  it('suspension blocks access immediately; restore brings it back', async () => {
    expect((await h.call('POST', `/o/acme/members/${mid.dev3}/suspend`, { token: tok.admin })).status).toBe(200);
    expect((await h.call('GET', '/o/acme', { token: tok.dev3 })).status).toBe(404);
    expect((await h.call('POST', `/o/acme/members/${mid.dev3}/restore`, { token: tok.admin })).status).toBe(200);
    expect((await h.call('GET', '/o/acme', { token: tok.dev3 })).status).toBe(200);
  });

  it('removing a manager unlinks their reports and keeps the record', async () => {
    const r = await h.call('DELETE', `/o/acme/members/${mid.sup}`, { token: tok.owner });
    expect(r.status).toBe(200);
    expect(r.body.unlinkedReports.sort()).toEqual([mid.dev, mid.sup2].sort());
    const list = await h.call('GET', '/o/acme/members', { token: tok.owner });
    expect(list.body.members.find((m: any) => m.id === mid.sup).status).toBe('left');
    expect(list.body.members.find((m: any) => m.id === mid.dev).reportsToId).toBeNull();
  });

  it('nobody can suspend the Owner; only the Owner transfers ownership, to an Admin', async () => {
    expect((await h.call('POST', `/o/acme/members/${mid.owner}/suspend`, { token: tok.admin })).status).toBe(403);
    expect((await h.call('POST', '/o/acme/members/transfer-ownership', { token: tok.admin, body: { membershipId: mid.admin } })).status).toBe(403);
    expect((await h.call('POST', '/o/acme/members/transfer-ownership', { token: tok.owner, body: { membershipId: mid.dev } })).status).toBe(400);
    expect((await h.call('POST', '/o/acme/members/transfer-ownership', { token: tok.owner, body: { membershipId: mid.admin } })).status).toBe(200);
    const list = await h.call('GET', '/o/acme/members', { token: tok.admin });
    const roles = Object.fromEntries(list.body.members.map((m: any) => [key(m), m.role]));
    expect(roles.admin).toBe('owner');
    expect(roles.owner).toBe('admin');
  });

  it('writes an audit trail', async () => {
    const rows = await h.deps.db.query.activityLog.findMany();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['member.updated', 'member.suspended', 'member.restored', 'member.removed', 'team.created', 'org.ownership_transferred']) {
      expect(actions).toContain(a);
    }
  });
});
