import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './helpers';

let h: Harness;
let owner: { token: string };
beforeAll(async () => {
  h = await setup();
  owner = await h.signup('owner@acme.test', 'Omar Owner');
});
afterAll(async () => { await h.close(); });

describe('FR-1.2 create organization', () => {
  it('creates the org and makes the creator its Owner', async () => {
    const r = await h.call('POST', '/orgs', { token: owner.token, body: { name: 'Acme Software', slug: 'acme' } });
    expect(r.status).toBe(201);
    expect(r.body.organization).toMatchObject({ slug: 'acme', role: 'owner' });

    const me = await h.call('GET', '/me', { token: owner.token });
    expect(me.body.organizations).toEqual([expect.objectContaining({ slug: 'acme', role: 'owner' })]);

    const home = await h.call('GET', '/o/acme', { token: owner.token });
    expect(home.body.organization).toMatchObject({ timezone: 'Asia/Karachi', workStart: '09:00', workEnd: '18:00', workDays: [1, 2, 3, 4, 5] });
    expect(home.body.checklist.items[0]).toMatchObject({ key: 'invite', done: false });
  });

  it('rejects taken, reserved and malformed slugs', async () => {
    expect((await h.call('POST', '/orgs', { token: owner.token, body: { name: 'Other', slug: 'acme' } })).status).toBe(409);
    expect((await h.call('POST', '/orgs', { token: owner.token, body: { name: 'Other', slug: 'admin' } })).status).toBe(400);
    expect((await h.call('POST', '/orgs', { token: owner.token, body: { name: 'Other', slug: '-bad-' } })).status).toBe(400);
    const avail = await h.call('GET', '/orgs/slug-available?slug=acme', { token: owner.token });
    expect(avail.body.available).toBe(false);
  });

  it('hides organizations from non-members', async () => {
    const stranger = await h.signup('stranger@else.test');
    expect((await h.call('GET', '/o/acme', { token: stranger.token })).status).toBe(404);
    expect((await h.call('GET', '/o/acme/members', { token: stranger.token })).status).toBe(404);
  });
});

describe('FR-1.4 / FR-1.5 invitations', () => {
  it('email invite: masked preview, wrong account refused, right account joins once', async () => {
    const r = await h.call('POST', '/o/acme/invitations', { token: owner.token, body: { kind: 'email', email: 'dev@acme.test', role: 'member' } });
    expect(r.status).toBe(201);
    const token = h.tokenFrom(h.lastLink('dev@acme.test'));
    expect(r.body.link).toContain(token);

    const preview = await h.call('GET', `/invitations/${token}`);
    expect(preview.body.invitation).toMatchObject({ orgName: 'Acme Software', role: 'member', invitedByName: 'Omar Owner' });
    expect(preview.body.invitation.email).not.toBe('dev@acme.test');

    const wrong = await h.signup('someone@else.test');
    expect((await h.call('POST', `/invitations/${token}/accept`, { token: wrong.token })).status).toBe(403);

    const dev = await h.signup('dev@acme.test', 'Dana Dev');
    const ok = await h.call('POST', `/invitations/${token}/accept`, { token: dev.token });
    expect(ok.status).toBe(200);
    expect(ok.body.organization.slug).toBe('acme');
    expect((await h.call('GET', '/me', { token: dev.token })).body.user.emailVerified).toBe(true);
    expect((await h.call('POST', `/invitations/${token}/accept`, { token: dev.token })).body.error.code).toBe('TOKEN_INVALID');

    const members = await h.call('GET', '/o/acme/members', { token: dev.token });
    expect(members.body.members.map((m: any) => m.role)).toEqual(['owner', 'member']);
  });

  it('refuses to invite someone who is already a member', async () => {
    const r = await h.call('POST', '/o/acme/invitations', { token: owner.token, body: { kind: 'email', email: 'dev@acme.test', role: 'member' } });
    expect(r.status).toBe(409);
  });

  it('link invite works for several people until revoked', async () => {
    const r = await h.call('POST', '/o/acme/invitations', { token: owner.token, body: { kind: 'link', role: 'supervisor' } });
    const token = h.tokenFrom(r.body.link);
    const s1 = await h.signup('sup1@acme.test', 'Sara Supervisor');
    const s2 = await h.signup('sup2@acme.test', 'Sami Supervisor');
    expect((await h.call('POST', `/invitations/${token}/accept`, { token: s1.token })).status).toBe(200);
    expect((await h.call('POST', `/invitations/${token}/accept`, { token: s2.token })).status).toBe(200);

    expect((await h.call('DELETE', `/o/acme/invitations/${r.body.invitation.id}`, { token: owner.token })).status).toBe(200);
    const late = await h.signup('late@acme.test');
    expect((await h.call('POST', `/invitations/${token}/accept`, { token: late.token })).status).toBe(404);
  });

  it('BR-14: supervisors may only invite Members; Members cannot invite', async () => {
    const sup = await h.call('POST', '/auth/login', { body: { email: 'sup1@acme.test', password: 'correct horse battery' } });
    const asAdmin = await h.call('POST', '/o/acme/invitations', { token: sup.body.accessToken, body: { kind: 'link', role: 'admin' } });
    expect(asAdmin.status).toBe(403);
    // Supervisors must invite into a team they lead (FR-1.4); without a team it is refused.
    const noTeam = await h.call('POST', '/o/acme/invitations', { token: sup.body.accessToken, body: { kind: 'link', role: 'member' } });
    expect(noTeam.status).toBe(403);

    const dev = await h.call('POST', '/auth/login', { body: { email: 'dev@acme.test', password: 'correct horse battery' } });
    expect((await h.call('POST', '/o/acme/invitations', { token: dev.body.accessToken, body: { kind: 'link', role: 'member' } })).status).toBe(403);
    expect((await h.call('GET', '/o/acme/invitations', { token: dev.body.accessToken })).status).toBe(403);
  });

  it('owner cannot be granted through an invitation', async () => {
    const r = await h.call('POST', '/o/acme/invitations', { token: owner.token, body: { kind: 'link', role: 'owner' } });
    expect(r.status).toBe(400);
  });

  it('marks the checklist "invite" step done and lets admins dismiss it', async () => {
    const home = await h.call('GET', '/o/acme', { token: owner.token });
    expect(home.body.checklist.items[0].done).toBe(true);
    expect((await h.call('PATCH', '/o/acme/checklist', { token: owner.token, body: { dismissed: true } })).status).toBe(200);
    expect((await h.call('GET', '/o/acme', { token: owner.token })).body.checklist.dismissed).toBe(true);
  });
});
