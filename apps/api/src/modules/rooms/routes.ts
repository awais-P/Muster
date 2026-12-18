// /o/:slug/rooms — Module 8: rooms, access, lock and knock, one room at a time, chat; FR-10.4–10.6 room roll call.
// Every broadcast goes out after its transaction commits.
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  answerKnockSchema, archiveRoomSchema, atLeast, createRoomSchema, KNOCK_TTL_MS, lockRoomSchema, messagesQuerySchema, pinMessageSchema,
  postMessageSchema, removeFromRoomSchema, roomMembersSchema, rollCallQuerySchema, updateRoomSchema,
} from '@muster/shared';
import { z } from 'zod';
import type { AppEnv, Deps, MemberCtx } from '../../context';
import type { DB, Tx } from '../../db/client';
import { memberships, organizations, roomAttendance, roomMembers, roomMessages, rooms, teamMembers, teams, users } from '../../db/schema';
import { audit } from '../../lib/audit';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { canEnter, canRead, canSee, ctxOf, loadRoom, roomCtx, type Room } from './access';
import { inScope, scopeOf } from '../members/scope';
import { recheckWatchers } from '../../realtime/socket';

type Me = MemberCtx['membership'];
type LeaveReason = NonNullable<(typeof roomAttendance.$inferSelect)['leaveReason']>;

function uniqueName(err: unknown): never {
  const e = err as { code?: string; cause?: { code?: string } };
  if (e?.code === '23505' || e?.cause?.code === '23505') throw conflict('A room with this name already exists', { name: 'Already taken' });
  throw err;
}

/** Closes open visits matching `where`; returns who left which room. */
export async function closeVisits(tx: DB | Tx, where: ReturnType<typeof and>, reason: LeaveReason) {
  return tx.update(roomAttendance).set({ leftAt: sql`now()`, leaveReason: reason })
    .where(and(isNull(roomAttendance.leftAt), where))
    .returning({ roomId: roomAttendance.roomId, m: roomAttendance.membershipId, orgId: roomAttendance.orgId });
}

async function participants(db: DB | Tx, roomIds: string[]) {
  if (!roomIds.length) return [];
  return db.select({ roomId: roomAttendance.roomId, id: memberships.id, name: users.fullName, joinedAt: roomAttendance.joinedAt })
    .from(roomAttendance).innerJoin(memberships, eq(memberships.id, roomAttendance.membershipId)).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(inArray(roomAttendance.roomId, roomIds), isNull(roomAttendance.leftAt))).orderBy(asc(roomAttendance.joinedAt));
}

async function assertTeam(db: DB, orgId: string, teamId: string | null | undefined) {
  if (!teamId) return;
  const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.orgId, orgId))).limit(1);
  if (!t) throw badRequest('Team not found', { teamId: 'Team not found' });
}

export const roomRoutes = (deps: Deps) => {
  const { db, hub } = deps;
  const changed = (orgId: string, ...roomIds: string[]) => {
    hub.emit(`org:${orgId}`, 'rooms:changed');
    for (const id of new Set(roomIds)) hub.emit(`room:${id}`, 'room:updated', { roomId: id });
  };
  async function load(c: { var: AppEnv['Variables'] }, id: string) {
    const { org, membership } = c.var.member;
    const room = await loadRoom(db, org.id, id);
    const ctx = await roomCtx(db, membership, room);
    if (!canSee(room, ctx)) throw notFound('Room not found');
    return { org, me: membership as Me, room, ctx };
  }

  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    /** FR-8.5 rooms dashboard: rooms I may see, with who is inside. Four queries for any number of rooms. */
    .get('/', validate('query', z.object({ archived: z.enum(['1']).optional() })), async (c) => {
      const { org, membership: me } = c.var.member;
      const archived = c.req.valid('query').archived === '1';
      const all = await db.select({ room: rooms, teamName: teams.name, teamLeadId: teams.leadId }).from(rooms).leftJoin(teams, eq(teams.id, rooms.teamId))
        .where(and(eq(rooms.orgId, org.id), eq(rooms.isArchived, archived))).orderBy(asc(rooms.name)).limit(300);
      const ids = all.map((r) => r.room.id);
      const [mine, people] = await Promise.all([
        ids.length ? db.select({ roomId: roomMembers.roomId, role: roomMembers.role }).from(roomMembers).where(and(eq(roomMembers.membershipId, me.id), inArray(roomMembers.roomId, ids))) : [],
        participants(db, ids),
      ]);
      const listed = new Map(mine.map((m) => [m.roomId, m.role]));
      const out = [];
      for (const { room, teamName, teamLeadId } of all) {
        const inside = people.filter((p) => p.roomId === room.id);
        const ctx = ctxOf(room, me, { listed: listed.get(room.id) ?? null, inside: inside.some((p) => p.id === me.id), teamLeadId });
        if (!canSee(room, ctx)) continue;
        out.push({
          id: room.id, name: room.name, description: room.description, kind: room.kind, access: room.access, isLocked: room.isLocked,
          isArchived: room.isArchived, maxParticipants: room.maxParticipants, teamId: room.teamId, teamName,
          participants: inside.map((p) => ({ id: p.id, name: p.name })), liveMeeting: false,
          here: ctx.inside, canEnter: canEnter(room, me, ctx) && (ctx.host || (!room.isLocked && !(room.maxParticipants && inside.length >= room.maxParticipants))),
          canAdmin: ctx.admin,
        });
      }
      return c.json({ rooms: out, canCreate: atLeast(me.role, 'supervisor') });
    })

    /** FR-8.1 (Supervisors and above). */
    .post('/', validate('json', createRoomSchema), async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'supervisor')) throw forbidden('Only Supervisors and Admins can create rooms');
      const b = c.req.valid('json');
      await assertTeam(db, org.id, b.teamId);
      const room = await db.transaction(async (tx) => {
        const [r] = await tx.insert(rooms).values({
          orgId: org.id, name: b.name, description: b.description ?? null, kind: b.kind, access: b.access,
          minRole: b.access === 'restricted' ? (b.minRole ?? null) : null, teamId: b.teamId ?? null, maxParticipants: b.maxParticipants ?? null, createdBy: membership.id,
        }).returning();
        await audit(tx, { orgId: org.id, actorId: membership.id, action: 'room.created', entityType: 'room', entityId: r!.id, changes: { name: b.name, access: b.access } });
        return r!;
      }).catch(uniqueName);
      changed(org.id);
      return c.json({ room }, 201);
    })

    /** Room page: settings, people inside (FR-10.5 live roll call), list, knocks, pinned announcements, my permissions. */
    .get('/:id', async (c) => {
      const { org, me, room, ctx } = await load(c, c.req.param('id'));
      const read = canRead(room, ctx);
      const [inside, list, pinned, team] = await Promise.all([
        participants(db, [room.id]),
        ctx.admin ? db.select({ id: memberships.id, name: users.fullName, role: roomMembers.role }).from(roomMembers)
          .innerJoin(memberships, eq(memberships.id, roomMembers.membershipId)).innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(roomMembers.roomId, room.id)).orderBy(asc(users.fullName)) : [],
        read ? db.select({ id: roomMessages.id, body: roomMessages.body, createdAt: roomMessages.createdAt, authorName: users.fullName })
          .from(roomMessages).leftJoin(memberships, eq(memberships.id, roomMessages.authorId)).leftJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(roomMessages.roomId, room.id), eq(roomMessages.isAnnouncement, true), isNull(roomMessages.deletedAt))).orderBy(desc(roomMessages.createdAt)).limit(5) : [],
        room.teamId ? db.select({ name: teams.name }).from(teams).where(eq(teams.id, room.teamId)).limit(1) : [],
      ]);
      // Join times are for people inside and for Supervisors (FR-10.5).
      const seeTimes = ctx.inside || ctx.host || atLeast(me.role, 'supervisor');
      const full = !!room.maxParticipants && inside.length >= room.maxParticipants;
      return c.json({
        room: { ...room, teamName: team[0]?.name ?? null },
        participants: inside.map((p) => ({ id: p.id, name: p.name, joinedAt: seeTimes ? p.joinedAt : null })),
        members: list, pinned, knocks: ctx.host ? hub.knocksFor(room.id) : [],
        can: {
          enter: canEnter(room, me, ctx) && (ctx.host || (!room.isLocked && !full)), read, here: ctx.inside, host: ctx.host, admin: ctx.admin,
          post: read && !room.isArchived, rollCall: read && atLeast(me.role, 'supervisor'),
        },
        orgId: org.id,
      });
    })

    .patch('/:id', validate('json', updateRoomSchema), async (c) => {
      const { org, me, room, ctx } = await load(c, c.req.param('id'));
      if (!ctx.admin) throw forbidden('Only the room’s Supervisor or an Admin can change it');
      if (room.isArchived) throw conflict('This room is archived. Restore it to change it.');
      const b = c.req.valid('json');
      await assertTeam(db, org.id, b.teamId);
      const access = b.access ?? room.access;
      const [r] = await db.update(rooms).set({ ...b, minRole: access === 'restricted' ? (b.minRole !== undefined ? b.minRole : room.minRole) : null })
        .where(eq(rooms.id, room.id)).returning().catch(uniqueName);
      await audit(db, { orgId: org.id, actorId: me.id, action: 'room.updated', entityType: 'room', entityId: room.id, changes: b });
      changed(org.id, room.id);
      void recheckWatchers(deps, room.id);
      return c.json({ room: r! });
    })

    /** Allow-list and hosts (restricted and private rooms). */
    .put('/:id/members', validate('json', roomMembersSchema), async (c) => {
      const { org, me, room, ctx } = await load(c, c.req.param('id'));
      if (!ctx.admin) throw forbidden('Only the room’s Supervisor or an Admin can change its list');
      if (room.isArchived) throw conflict('This room is archived. Restore it to change it.');
      const list = [...new Map(c.req.valid('json').members.map((m) => [m.membershipId, m])).values()];
      if (list.length) {
        const ok = await db.select({ id: memberships.id }).from(memberships)
          .where(and(eq(memberships.orgId, org.id), eq(memberships.status, 'active'), inArray(memberships.id, list.map((m) => m.membershipId))));
        if (ok.length !== list.length) throw badRequest('Some people are not active members of this organization');
      }
      await db.transaction(async (tx) => {
        await tx.delete(roomMembers).where(eq(roomMembers.roomId, room.id));
        if (list.length) await tx.insert(roomMembers).values(list.map((m) => ({ roomId: room.id, membershipId: m.membershipId, role: m.role, addedBy: me.id })));
        await audit(tx, { orgId: org.id, actorId: me.id, action: 'room.members_set', entityType: 'room', entityId: room.id, changes: { count: list.length } });
      });
      changed(org.id, room.id);
      void recheckWatchers(deps, room.id);
      return c.json({ ok: true });
    })

    /** FR-8.6: joining moves me out of any other room; both are recorded (FR-10.4). */
    .post('/:id/join', async (c) => {
      const { org, me, room, ctx } = await load(c, c.req.param('id'));
      if (room.isArchived) throw conflict('This room is archived');
      const left = await db.transaction(async (tx) => {
        await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.id, me.id)).for('update');
        const [open] = await tx.select({ id: roomAttendance.id, roomId: roomAttendance.roomId }).from(roomAttendance)
          .where(and(eq(roomAttendance.membershipId, me.id), isNull(roomAttendance.leftAt))).limit(1);
        if (open?.roomId === room.id) return null;
        if (room.maxParticipants) await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, room.id)).for('update'); // capacity is checked one join at a time
        const [{ n } = { n: 0 }] = room.maxParticipants
          ? await tx.select({ n: count() }).from(roomAttendance).where(and(eq(roomAttendance.roomId, room.id), isNull(roomAttendance.leftAt))) : [];
        const full = !!room.maxParticipants && n >= room.maxParticipants;
        const free = canEnter(room, me, ctx) && (ctx.host || (!room.isLocked && !full));
        if (!free && !hub.consumeAdmission(room.id, me.id)) {
          throw new AppError(403, 'KNOCK_REQUIRED', room.isLocked ? 'This room is locked. Knock to ask a host to let you in.'
            : full ? 'This room is full. Knock to ask a host to let you in.' : 'You are not on this room’s list. Knock to ask a host to let you in.');
        }
        const closed = open ? await closeVisits(tx, eq(roomAttendance.id, open.id), 'left') : [];
        await tx.insert(roomAttendance).values({ orgId: org.id, roomId: room.id, membershipId: me.id, client: 'web' });
        return closed[0]?.roomId ?? null;
      });
      changed(org.id, room.id, ...(left ? [left] : []));
      hub.touch(org.id, me.id);
      return c.json({ ok: true, leftRoomId: left });
    })
    .post('/:id/leave', async (c) => {
      const { org, membership } = c.var.member;
      const room = await loadRoom(db, org.id, c.req.param('id'));
      const closed = await closeVisits(db, and(eq(roomAttendance.roomId, room.id), eq(roomAttendance.membershipId, membership.id)), 'left');
      if (closed.length) { changed(org.id, room.id); hub.touch(org.id, membership.id); void recheckWatchers(deps, room.id); }
      return c.json({ ok: true });
    })

    /** FR-8.3: people already inside stay; locking and unlocking are logged. */
    .post('/:id/lock', validate('json', lockRoomSchema), async (c) => {
      const { org, me, room, ctx } = await load(c, c.req.param('id'));
      if (!ctx.host) throw forbidden('Only a host, the room’s Supervisor or an Admin can lock it');
      const { locked } = c.req.valid('json');
      if (room.isLocked !== locked) {
        await db.transaction(async (tx) => {
          await tx.update(rooms).set({ isLocked: locked }).where(eq(rooms.id, room.id));
          await audit(tx, { orgId: org.id, actorId: me.id, action: locked ? 'room.locked' : 'room.unlocked', entityType: 'room', entityId: room.id });
        });
        changed(org.id, room.id);
      }
      return c.json({ locked });
    })

    /** FR-8.4 knock: a host inside admits or declines; the knock expires after 2 minutes. */
    .post('/:id/knock', async (c) => {
      const { org, me, room } = await load(c, c.req.param('id'));
      if (room.isArchived) throw conflict('This room is archived');
      const [u] = await db.select({ name: users.fullName }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.id, me.id)).limit(1);
      hub.knock(room.id, { membershipId: me.id, name: u?.name ?? 'Someone', at: Date.now() });
      hub.emit(`room:${room.id}`, 'room:knock', { roomId: room.id });
      void org;
      return c.json({ expiresAt: new Date(Date.now() + KNOCK_TTL_MS).toISOString() });
    })
    .post('/:id/knocks/:memberId', validate('json', answerKnockSchema), async (c) => {
      const { room, ctx } = await load(c, c.req.param('id'));
      if (!ctx.host) throw forbidden('Only a host can answer a knock');
      const memberId = c.req.param('memberId');
      const { admit } = c.req.valid('json');
      if (!hub.answerKnock(room.id, memberId, admit)) throw notFound('This knock has expired');
      hub.emit(`user:${memberId}`, 'room:knock_answer', { roomId: room.id, roomName: room.name, admit });
      hub.emit(`room:${room.id}`, 'room:knock', { roomId: room.id });
      return c.json({ ok: true });
    })

    /** FR-8.7: leave reason "removed". */
    .post('/:id/remove', validate('json', removeFromRoomSchema), async (c) => {
      const { org, me, room, ctx } = await load(c, c.req.param('id'));
      if (!ctx.host) throw forbidden('Only a host, the room’s Supervisor or an Admin can remove people');
      const { membershipId } = c.req.valid('json');
      const closed = await db.transaction(async (tx) => {
        const rows = await closeVisits(tx, and(eq(roomAttendance.roomId, room.id), eq(roomAttendance.membershipId, membershipId)), 'removed');
        if (rows.length) await audit(tx, { orgId: org.id, actorId: me.id, action: 'room.removed_member', entityType: 'room', entityId: room.id, changes: { membershipId } });
        return rows;
      });
      if (!closed.length) throw notFound('They are not in this room');
      hub.emit(`user:${membershipId}`, 'room:removed', { roomId: room.id, roomName: room.name });
      changed(org.id, room.id);
      hub.touch(org.id, membershipId);
      void recheckWatchers(deps, room.id);
      return c.json({ ok: true });
    })

    /** FR-8.9: archived rooms are read-only; history and attendance stay. */
    .post('/:id/archive', validate('json', archiveRoomSchema), async (c) => {
      const { org, me, room, ctx } = await load(c, c.req.param('id'));
      if (!ctx.admin) throw forbidden('Only the room’s Supervisor or an Admin can archive it');
      const { archived } = c.req.valid('json');
      const closed = await db.transaction(async (tx) => {
        await tx.update(rooms).set({ isArchived: archived, isLocked: false }).where(eq(rooms.id, room.id));
        await audit(tx, { orgId: org.id, actorId: me.id, action: archived ? 'room.archived' : 'room.restored', entityType: 'room', entityId: room.id });
        return archived ? closeVisits(tx, eq(roomAttendance.roomId, room.id), 'removed') : [];
      });
      for (const v of closed) { hub.emit(`user:${v.m}`, 'room:removed', { roomId: room.id, roomName: room.name }); hub.touch(org.id, v.m); }
      changed(org.id, room.id);
      void recheckWatchers(deps, room.id);
      return c.json({ archived });
    })

    // ── Chat (FR-8.8) ──
    .get('/:id/messages', validate('query', messagesQuerySchema), async (c) => {
      const { room, ctx } = await load(c, c.req.param('id'));
      if (!canRead(room, ctx)) throw forbidden('Only people on this room’s list can read its chat');
      const q = c.req.valid('query');
      const replies = sql<number>`(SELECT count(*)::int FROM ${roomMessages} r WHERE r.parent_id = ${roomMessages.id} AND r.deleted_at IS NULL)`;
      const rows = await db.select({
        id: roomMessages.id, parentId: roomMessages.parentId, body: roomMessages.body, isAnnouncement: roomMessages.isAnnouncement,
        createdAt: roomMessages.createdAt, authorId: roomMessages.authorId, authorName: users.fullName, replies,
      }).from(roomMessages).leftJoin(memberships, eq(memberships.id, roomMessages.authorId)).leftJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(roomMessages.roomId, room.id), isNull(roomMessages.deletedAt),
          q.parentId ? eq(roomMessages.parentId, q.parentId) : isNull(roomMessages.parentId),
          q.before ? lt(roomMessages.createdAt, new Date(q.before)) : undefined))
        .orderBy(desc(roomMessages.createdAt), desc(roomMessages.id)).limit(q.parentId ? 200 : 50);
      return c.json({ messages: rows.reverse(), more: !q.parentId && rows.length === 50 });
    })
    .post('/:id/messages', validate('json', postMessageSchema), async (c) => {
      const { me, room, ctx } = await load(c, c.req.param('id'));
      if (!canRead(room, ctx)) throw forbidden('Only people on this room’s list can post here');
      if (room.isArchived) throw conflict('This room is archived');
      const b = c.req.valid('json');
      if (b.isAnnouncement && (!ctx.admin || b.parentId)) throw forbidden('Only the room’s Supervisor or an Admin can post announcements');
      if (b.parentId) {
        const [p] = await db.select({ parentId: roomMessages.parentId }).from(roomMessages)
          .where(and(eq(roomMessages.id, b.parentId), eq(roomMessages.roomId, room.id), isNull(roomMessages.deletedAt))).limit(1);
        if (!p) throw notFound('Message not found');
        if (p.parentId) throw badRequest('Reply to the thread’s first message');
      }
      const [m] = await db.insert(roomMessages).values({ roomId: room.id, authorId: me.id, parentId: b.parentId ?? null, body: b.body, isAnnouncement: !!b.isAnnouncement }).returning();
      hub.emit(`room:${room.id}`, 'room:message', { roomId: room.id, parentId: m!.parentId, id: m!.id });
      return c.json({ message: m! }, 201);
    })
    .delete('/:id/messages/:mid', async (c) => {
      const { me, room, ctx } = await load(c, c.req.param('id'));
      if (room.isArchived) throw conflict('This room is archived; its history is kept as it was');
      const done = await db.update(roomMessages).set({ deletedAt: sql`now()` })
        .where(and(eq(roomMessages.id, c.req.param('mid')), eq(roomMessages.roomId, room.id), isNull(roomMessages.deletedAt),
          ctx.admin ? undefined : eq(roomMessages.authorId, me.id))).returning({ id: roomMessages.id, parentId: roomMessages.parentId });
      if (!done.length) throw notFound('Message not found');
      hub.emit(`room:${room.id}`, 'room:message', { roomId: room.id, parentId: done[0]!.parentId, id: done[0]!.id });
      return c.json({ ok: true });
    })
    .post('/:id/messages/:mid/pin', validate('json', pinMessageSchema), async (c) => {
      const { room, ctx } = await load(c, c.req.param('id'));
      if (!ctx.admin) throw forbidden('Only the room’s Supervisor or an Admin can pin announcements');
      if (room.isArchived) throw conflict('This room is archived; its history is kept as it was');
      const done = await db.update(roomMessages).set({ isAnnouncement: c.req.valid('json').pinned })
        .where(and(eq(roomMessages.id, c.req.param('mid')), eq(roomMessages.roomId, room.id), isNull(roomMessages.parentId), isNull(roomMessages.deletedAt)))
        .returning({ id: roomMessages.id });
      if (!done.length) throw notFound('Message not found');
      hub.emit(`room:${room.id}`, 'room:message', { roomId: room.id, parentId: null, id: done[0]!.id });
      hub.emit(`room:${room.id}`, 'room:updated', { roomId: room.id });
      return c.json({ ok: true });
    })

    /**
     * FR-10.6 roll call for a window: expected people (the room's list, else its team) marked present, late or absent;
     * late = first join more than the grace period after the window starts. Others who came are listed as guests.
     */
    .get('/:id/roll-call', validate('query', rollCallQuerySchema), async (c) => {
      const { org, me, room, ctx } = await load(c, c.req.param('id'));
      // BR-17: attendance is visible to Supervisors (their scope) and Admins only, never to other members.
      if (!(canRead(room, ctx) && atLeast(me.role, 'supervisor'))) throw forbidden('Only Supervisors and Admins can see a roll call');
      const scope = await scopeOf(db, org.id, me);
      const mine = (id: string) => id === me.id || inScope(scope, id);
      const q = c.req.valid('query');
      const from = new Date(q.from), to = new Date(q.to);
      const expected = await expectedPeople(db, room);
      const [{ grace } = { grace: 15 }] = await db.select({ grace: organizations.lateAfterMinutes }).from(organizations).where(eq(organizations.id, org.id)).limit(1);
      const visits = await db.select({ m: roomAttendance.membershipId, name: users.fullName, joinedAt: roomAttendance.joinedAt, leftAt: roomAttendance.leftAt })
        .from(roomAttendance).innerJoin(memberships, eq(memberships.id, roomAttendance.membershipId)).innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(roomAttendance.roomId, room.id), lt(roomAttendance.joinedAt, to), or(isNull(roomAttendance.leftAt), gt(roomAttendance.leftAt, from))))
        .orderBy(asc(roomAttendance.joinedAt)).limit(5000);
      const byPerson = new Map<string, { name: string; first: Date; seconds: number; visits: number }>();
      for (const v of visits) {
        const start = v.joinedAt < from ? from : v.joinedAt;
        const end = !v.leftAt || v.leftAt > to ? (to.getTime() > Date.now() ? new Date() : to) : v.leftAt;
        const p = byPerson.get(v.m) ?? { name: v.name, first: start, seconds: 0, visits: 0 };
        if (start < p.first) p.first = start;
        p.seconds += Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
        p.visits++;
        byPerson.set(v.m, p);
      }
      const lateAfter = from.getTime() + grace * 60_000;
      const rows = expected.map((e) => {
        const p = byPerson.get(e.id);
        return { id: e.id, name: e.name, expected: true, status: !p ? 'absent' as const : p.first.getTime() > lateAfter ? 'late' as const : 'present' as const,
          firstJoinAt: p?.first ?? null, seconds: p?.seconds ?? 0, visits: p?.visits ?? 0 };
      });
      for (const [id, p] of byPerson) {
        if (!expected.some((e) => e.id === id)) rows.push({ id, name: p.name, expected: false, status: p.first.getTime() > lateAfter ? 'late' : 'present', firstJoinAt: p.first, seconds: p.seconds, visits: p.visits });
      }
      return c.json({ from, to, graceMinutes: grace, expectedFrom: room.teamId && !expected.listed ? 'team' : 'list', rows: rows.filter((r) => mine(r.id)) });
    });
};

/** Expected people for a roll call: the room's list if it has one, otherwise its team. */
async function expectedPeople(db: DB, room: Room) {
  const listed = await db.select({ id: memberships.id, name: users.fullName }).from(roomMembers)
    .innerJoin(memberships, eq(memberships.id, roomMembers.membershipId)).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(roomMembers.roomId, room.id), eq(memberships.status, 'active'))).orderBy(asc(users.fullName));
  if (listed.length || !room.teamId) return Object.assign(listed, { listed: true });
  const team = await db.select({ id: memberships.id, name: users.fullName }).from(teamMembers)
    .innerJoin(memberships, eq(memberships.id, teamMembers.membershipId)).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(teamMembers.teamId, room.teamId), eq(memberships.status, 'active'))).orderBy(asc(users.fullName));
  return Object.assign(team, { listed: false });
}
