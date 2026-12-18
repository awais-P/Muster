// Module 8 — who may see, enter, read, host and administer a room (FR-8.2 … 8.4, 8.8).
import { and, eq, isNull } from 'drizzle-orm';
import { atLeast, type Role } from '@muster/shared';
import type { DB, Tx } from '../../db/client';
import { roomAttendance, roomMembers, rooms, teams } from '../../db/schema';
import { notFound } from '../../lib/errors';

export type Room = typeof rooms.$inferSelect;
export type Me = { id: string; role: Role };
export type RoomCtx = {
  /** My row on the room's list, if any. */
  listed: 'host' | 'member' | null;
  /** I am inside right now. */
  inside: boolean;
  /** Admin, or the Supervisor who created the room or leads its team: edit, archive, members, pins. */
  admin: boolean;
  /** admin, or a listed host: lock, admit knocks, remove people. */
  host: boolean;
};

export async function loadRoom(db: DB | Tx, orgId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Room not found');
  const [r] = await db.select().from(rooms).where(and(eq(rooms.id, id), eq(rooms.orgId, orgId))).limit(1);
  if (!r) throw notFound('Room not found');
  return r;
}

/** Pure rule, given the facts (used by the list endpoint, which loads facts for all rooms at once). */
export function ctxOf(room: Pick<Room, 'createdBy'>, me: Me, f: { listed: RoomCtx['listed']; inside: boolean; teamLeadId: string | null }): RoomCtx {
  const admin = atLeast(me.role, 'admin') || (atLeast(me.role, 'supervisor') && (room.createdBy === me.id || f.teamLeadId === me.id));
  return { listed: f.listed, inside: f.inside, admin, host: admin || f.listed === 'host' };
}

export async function roomCtx(db: DB | Tx, me: Me, room: Room): Promise<RoomCtx> {
  const [listed, inside, team] = await Promise.all([
    db.select({ role: roomMembers.role }).from(roomMembers).where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.membershipId, me.id))).limit(1),
    db.select({ id: roomAttendance.id }).from(roomAttendance).where(and(eq(roomAttendance.roomId, room.id), eq(roomAttendance.membershipId, me.id), isNull(roomAttendance.leftAt))).limit(1),
    room.teamId ? db.select({ leadId: teams.leadId }).from(teams).where(eq(teams.id, room.teamId)).limit(1) : Promise.resolve([]),
  ]);
  return ctxOf(room, me, { listed: listed[0]?.role ?? null, inside: inside.length > 0, teamLeadId: team[0]?.leadId ?? null });
}

/** FR-8.2: open and restricted rooms are visible to everyone; private ones to their list (and Supervisors in scope / Admins). */
export const canSee = (room: Pick<Room, 'access'>, c: RoomCtx) => room.access !== 'private' || c.listed !== null || c.admin || c.inside;
/** Entering without knocking (lock and capacity are checked separately). */
export const canEnter = (room: Pick<Room, 'access' | 'minRole'>, me: Me, c: RoomCtx) =>
  c.host || room.access === 'open' || c.listed !== null || (room.access === 'restricted' && !!room.minRole && atLeast(me.role, room.minRole));
/** FR-8.8: only listed people (and whoever is inside) read a restricted or private room's chat. */
export const canRead = (room: Pick<Room, 'access'>, c: RoomCtx) => (room.access === 'open' ? canSee(room, c) : c.listed !== null || c.host || c.inside);

export async function canReadRoom(db: DB, orgId: string, me: Me, roomId: string) {
  const room = await loadRoom(db, orgId, roomId);
  return canRead(room, await roomCtx(db, me, room));
}
