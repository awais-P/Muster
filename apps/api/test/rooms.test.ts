import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rate-limit';
import { rowsOf } from '../src/lib/sql';
import { sweepDisconnected } from '../src/modules/presence/service';
import { setup, type Harness } from './helpers';

let h: Harness;
const tok: Record<string, string> = {};
const mid = {} as Record<'owner' | 'admin' | 'sup' | 'dev' | 'qa' | 'outsider', string> & Record<string, string>;
let teamId = '';

/** "sup" leads the ERP team (dev, qa); "outsider" is a member outside it; "admin" is an Admin. */
beforeAll(async () => {
  h = await setup();
  h.deps.limits.signup = new RateLimiter(100, 3600_000);
  tok.owner = (await h.signup('owner@r.test', 'Olivia Owner')).token;
  await h.call('POST', '/orgs', { token: tok.owner, body: { name: 'Acme', slug: 'acme' } });
  for (const [key, role] of [['admin', 'admin'], ['sup', 'supervisor'], ['dev', 'member'], ['qa', 'member'], ['outsider', 'member']] as const) {
    const inv = await h.call('POST', '/o/acme/invitations', { token: tok.owner, body: { kind: 'link', role } });
    tok[key] = (await h.signup(`${key}@r.test`, `${key} Person`)).token;
    await h.call('POST', `/invitations/${h.tokenFrom(inv.body.link)}/accept`, { token: tok[key] });
  }
  for (const m of (await h.call('GET', '/o/acme/members', { token: tok.owner })).body.members) mid[m.email.split('@')[0]] = m.id;
  teamId = (await h.call('POST', '/o/acme/teams', { token: tok.owner, body: { name: 'ERP Team', leadId: mid.sup } })).body.team.id;
  for (const k of ['dev', 'qa']) await h.call('POST', `/o/acme/teams/${teamId}/members`, { token: tok.owner, body: { membershipId: mid[k] } });
});
afterAll(async () => { await h.close(); });

const R = (who: string, method: string, path: string, body?: unknown) => h.call(method, `/o/acme/rooms${path}`, { token: tok[who], body });
const visits = async (m: string) => rowsOf<{ room_id: string; left_at: string | null; leave_reason: string | null }>(
  await h.deps.db.execute(sql`SELECT room_id, left_at, leave_reason FROM room_attendance WHERE membership_id = ${m} ORDER BY joined_at, id`));
const sent = (event: string) => h.deps.hub.sent.filter((e) => e.event === event);

describe('FR-8.1/8.2 create and access levels', () => {
  it('only Supervisors and above create rooms; names are unique (any case)', async () => {
    expect((await R('dev', 'POST', '', { name: 'Lounge' })).status).toBe(403);
    expect((await R('sup', 'POST', '', { name: 'Lounge', kind: 'social' })).status).toBe(201);
    expect((await R('admin', 'POST', '', { name: 'lounge' })).status).toBe(409);
  });

  it('private rooms are hidden from people not on their list; restricted ones are visible but need the list or a role', async () => {
    const priv = (await R('sup', 'POST', '', { name: 'Leads', access: 'private' })).body.room.id;
    const restr = (await R('sup', 'POST', '', { name: 'QA Corner', access: 'restricted', minRole: 'supervisor', teamId })).body.room.id;
    const names = (who: string) => R(who, 'GET', '').then((r) => r.body.rooms.map((x: any) => x.name));
    expect(await names('dev')).not.toContain('Leads');
    expect(await names('dev')).toContain('QA Corner');
    expect(await names('admin')).toContain('Leads'); // Admins always see every room
    expect((await R('dev', 'GET', `/${priv}`)).status).toBe(404);

    const denied = await R('dev', 'POST', `/${restr}/join`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('KNOCK_REQUIRED');
    await R('sup', 'PUT', `/${restr}/members`, { members: [{ membershipId: mid.dev, role: 'member' }] });
    expect((await R('dev', 'POST', `/${restr}/join`)).status).toBe(200);
    expect((await R('dev', 'GET', `/${priv}`)).status).toBe(404);
    await R('dev', 'POST', `/${restr}/leave`);
  });
});

describe('FR-8.6 one room at a time, FR-10.4 room log', () => {
  it('joining another room leaves the first; every visit is a new row', async () => {
    const a = (await R('sup', 'POST', '', { name: 'Room A' })).body.room.id;
    const b = (await R('sup', 'POST', '', { name: 'Room B' })).body.room.id;
    await R('qa', 'POST', `/${a}/join`);
    expect((await R('qa', 'POST', `/${a}/join`)).status).toBe(200); // idempotent
    const moved = await R('qa', 'POST', `/${b}/join`);
    expect(moved.body.leftRoomId).toBe(a);
    await R('qa', 'POST', `/${b}/leave`);
    await R('qa', 'POST', `/${b}/join`);
    const v = (await visits(mid.qa)).filter((x) => [a, b].includes(x.room_id));
    expect(v.map((x) => [x.room_id === a ? 'A' : 'B', x.leave_reason])).toEqual([['A', 'left'], ['B', 'left'], ['B', null]]);
    expect(sent('rooms:changed').length).toBeGreaterThan(0);

    const tile = (await R('outsider', 'GET', '')).body.rooms.find((r: any) => r.id === b);
    expect(tile.participants.map((p: any) => p.name)).toEqual(['qa Person']);
    await R('qa', 'POST', `/${b}/leave`);
  });
});

describe('FR-8.3 lock, FR-8.4 knock, FR-8.7 remove', () => {
  it('a locked room keeps people inside, sends others to knock, and an admission lasts one visit', async () => {
    const room = (await R('sup', 'POST', '', { name: 'Stand-up', kind: 'meeting', teamId })).body.room.id;
    await R('qa', 'POST', `/${room}/join`);
    expect((await R('dev', 'POST', `/${room}/lock`, { locked: true })).status).toBe(403);
    expect((await R('sup', 'POST', `/${room}/lock`, { locked: true })).status).toBe(200);
    expect((await R('qa', 'GET', `/${room}`)).body.participants).toHaveLength(1); // still inside
    const logged = rowsOf<{ n: number }>(await h.deps.db.execute(sql`SELECT count(*)::int AS n FROM activity_log WHERE action = 'room.locked' AND entity_id = ${room}`));
    expect(logged[0]!.n).toBe(1);

    expect((await R('dev', 'POST', `/${room}/join`)).body.error.code).toBe('KNOCK_REQUIRED');
    expect((await R('dev', 'POST', `/${room}/knock`)).status).toBe(200);
    const page = (await R('sup', 'GET', `/${room}`)).body;
    expect(page.knocks.map((k: any) => k.membershipId)).toEqual([mid.dev]);
    expect((await R('qa', 'GET', `/${room}`)).body.knocks).toEqual([]); // only hosts see knocks
    expect((await R('qa', 'POST', `/${room}/knocks/${mid.dev}`, { admit: true })).status).toBe(403);
    await R('sup', 'POST', `/${room}/knocks/${mid.dev}`, { admit: true });
    expect(sent('room:knock_answer').at(-1)).toMatchObject({ to: [`user:${mid.dev}`], data: { roomId: room, admit: true } });
    expect((await R('dev', 'POST', `/${room}/join`)).status).toBe(200);
    await R('dev', 'POST', `/${room}/leave`);
    expect((await R('dev', 'POST', `/${room}/join`)).status).toBe(403); // the admission was for one visit

    expect((await R('sup', 'POST', `/${room}/remove`, { membershipId: mid.qa })).status).toBe(200);
    expect((await visits(mid.qa)).at(-1)).toMatchObject({ room_id: room, leave_reason: 'removed' });
    expect(sent('room:removed').at(-1)!.to).toEqual([`user:${mid.qa}`]);
  });
});

describe('FR-8.8 chat and FR-8.9 archive', () => {
  it('threads, announcements by the room’s Supervisor only, private chat for the list only, archive is read-only', async () => {
    const room = (await R('sup', 'POST', '', { name: 'Chat Room', teamId })).body.room.id;
    const first = (await R('dev', 'POST', `/${room}/messages`, { body: 'Build is green' })).body.message;
    await R('qa', 'POST', `/${room}/messages`, { body: 'Nice', parentId: first.id });
    expect((await R('dev', 'POST', `/${room}/messages`, { body: 'x'.repeat(4001) })).status).toBe(400);
    expect((await R('dev', 'POST', `/${room}/messages`, { body: 'Hear ye', isAnnouncement: true })).status).toBe(403);
    expect((await R('sup', 'POST', `/${room}/messages`, { body: 'Demo at 4', isAnnouncement: true })).status).toBe(201);
    const top = (await R('outsider', 'GET', `/${room}/messages`)).body.messages;
    expect(top.map((m: any) => [m.body, m.replies])).toEqual([['Build is green', 1], ['Demo at 4', 0]]);
    expect((await R('dev', 'GET', `/${room}/messages?parentId=${first.id}`)).body.messages.map((m: any) => m.body)).toEqual(['Nice']);
    expect((await R('dev', 'GET', `/${room}`)).body.pinned.map((m: any) => m.body)).toEqual(['Demo at 4']);
    expect(sent('room:message').filter((e) => e.to[0] === `room:${room}`)).toHaveLength(3);

    await R('dev', 'POST', `/${room}/join`);
    await R('sup', 'PATCH', `/${room}`, { access: 'restricted' });
    expect((await R('outsider', 'GET', `/${room}/messages`)).status).toBe(403);
    expect((await R('dev', 'GET', `/${room}/messages`)).status).toBe(200); // inside, so still reads

    expect((await R('dev', 'POST', `/${room}/archive`, { archived: true })).status).toBe(403);
    expect((await R('sup', 'POST', `/${room}/archive`, { archived: true })).status).toBe(200);
    expect((await visits(mid.dev)).at(-1)).toMatchObject({ room_id: room, leave_reason: 'removed' });
    expect((await R('sup', 'POST', `/${room}/messages`, { body: 'hello?' })).status).toBe(409);
    expect((await R('dev', 'POST', `/${room}/join`)).status).toBe(409);
    expect((await R('dev', 'GET', '')).body.rooms.map((r: any) => r.id)).not.toContain(room);
    expect((await R('dev', 'GET', '?archived=1')).body.rooms.map((r: any) => r.id)).toContain(room);
  });
});

describe('FR-10.5/10.6 roll call', () => {
  it('marks the team present, late or absent for a window; guests are listed separately', async () => {
    const room = (await R('sup', 'POST', '', { name: 'Daily', kind: 'meeting', teamId })).body.room.id;
    const from = new Date(Date.now() - 60 * 60_000), to = new Date();
    await R('dev', 'POST', `/${room}/join`);
    await R('outsider', 'POST', `/${room}/join`);
    // dev came 5 minutes after the start (inside the 15-minute grace); the outsider 30 minutes after.
    await h.deps.db.execute(sql`UPDATE room_attendance SET joined_at = ${new Date(from.getTime() + 5 * 60_000).toISOString()}::timestamptz WHERE room_id = ${room} AND membership_id = ${mid.dev}`);
    await h.deps.db.execute(sql`UPDATE room_attendance SET joined_at = ${new Date(from.getTime() + 30 * 60_000).toISOString()}::timestamptz WHERE room_id = ${room} AND membership_id = ${mid.outsider}`);
    const q = `?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
    expect((await R('outsider', 'GET', `/${room}/roll-call${q}`)).status).toBe(403);
    expect((await R('dev', 'GET', `/${room}/roll-call${q}`)).status).toBe(403); // BR-17: members never see colleagues' attendance
    const names = async (who: string) => Object.fromEntries((await R(who, 'GET', `/${room}/roll-call${q}`)).body.rows.map((r: any) => [r.name, [r.status, r.expected]]));
    // The Admin sees everyone, guests included; the Supervisor only people in their scope (team leads are team members).
    expect(await names('owner')).toEqual({ 'dev Person': ['present', true], 'qa Person': ['absent', true], 'sup Person': ['absent', true], 'outsider Person': ['late', false] });
    expect(await names('sup')).toEqual({ 'dev Person': ['present', true], 'qa Person': ['absent', true], 'sup Person': ['absent', true] });
    const live = (await R('dev', 'GET', `/${room}`)).body.participants;
    expect(live.every((p: any) => p.joinedAt)).toBe(true); // FR-10.5 join times for people inside
    expect((await R('qa', 'GET', `/${room}`)).body.participants.every((p: any) => p.joinedAt === null)).toBe(true);
    await R('dev', 'POST', `/${room}/leave`);
    await R('outsider', 'POST', `/${room}/leave`);
  });
});

describe('Module 9 presence', () => {
  it('derives states with the right precedence; DND never shows while offline', async () => {
    const P = async (who: keyof typeof mid) => Object.fromEntries((await h.call('GET', '/o/acme/presence', { token: tok.owner })).body.members.map((m: any) => [m.id, m]))[mid[who]!];
    expect((await P('dev')).state).toBe('offline');
    h.deps.hub.connect('org', mid.dev, 'device-1');
    expect((await P('dev')).state).toBe('available');
    h.deps.hub.activity(mid.dev, 'device-1', false);
    expect((await P('dev')).state).toBe('away');
    h.deps.hub.connect('org', mid.dev, 'device-2'); // another active device wins (FR-9.4)
    expect((await P('dev')).state).toBe('available');

    const lounge = (await R('dev', 'GET', '')).body.rooms.find((r: any) => r.name === 'Lounge').id;
    await R('dev', 'POST', `/${lounge}/join`);
    expect(await P('dev')).toMatchObject({ state: 'in_room', roomId: lounge });

    await h.call('PUT', '/o/acme/presence/status', { token: tok.dev, body: { dndMinutes: 30, text: 'Deep work', textMinutes: 60 } });
    expect(await P('dev')).toMatchObject({ state: 'dnd', statusText: 'Deep work' });
    await h.call('PUT', '/o/acme/presence/status', { token: tok.dev, body: { dndMinutes: null } });
    expect((await P('dev')).state).toBe('in_room');

    await h.call('PUT', '/o/acme/presence/status', { token: tok.qa, body: { dndMinutes: 30 } });
    expect((await P('qa')).state).toBe('offline'); // a manual state is never "more available"

    h.deps.hub.disconnect(mid.dev, 'device-1');
    h.deps.hub.disconnect(mid.dev, 'device-2');
    await sweepDisconnected(h.deps.db, h.deps.hub, 0); // FR-9.3: gone past the grace period
    expect((await visits(mid.dev)).at(-1)).toMatchObject({ room_id: lounge, leave_reason: 'disconnected' });
    expect((await P('dev')).state).toBe('offline');
  });
});
