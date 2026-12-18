// Module 9 — presence. Device state lives in memory (Hub); the rest comes from database facts:
// a running timer (Working) and an open room visit (In room). Only changes are broadcast (spec §3.6.1).
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { PresenceState } from '@muster/shared';
import type { DB } from '../../db/client';
import { memberships, organizations, roomAttendance, timeEntries } from '../../db/schema';
import type { Hub } from '../../realtime/hub';
import { stopEntries } from '../time/service';

export type Presence = {
  id: string; state: PresenceState; roomId: string | null;
  statusText: string | null; dndUntil: string | null; lastSeenAt: string | null;
};

/** Presence for the org's active members (or just `ids`). Three indexed queries, whatever the org size. */
export async function presenceOf(db: DB, hub: Hub, orgId: string, ids?: string[]): Promise<Presence[]> {
  if (ids && !ids.length) return [];
  const [people, timers, visits] = await Promise.all([
    db.select({ id: memberships.id, lastSeenAt: memberships.lastSeenAt, statusText: memberships.statusText, statusExpiresAt: memberships.statusExpiresAt, dndUntil: memberships.dndUntil })
      .from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.status, 'active'), ids ? inArray(memberships.id, ids) : undefined)),
    db.select({ m: timeEntries.membershipId }).from(timeEntries)
      .where(and(eq(timeEntries.orgId, orgId), isNull(timeEntries.endedAt), ids ? inArray(timeEntries.membershipId, ids) : undefined)),
    db.select({ m: roomAttendance.membershipId, roomId: roomAttendance.roomId }).from(roomAttendance)
      .where(and(eq(roomAttendance.orgId, orgId), isNull(roomAttendance.leftAt), ids ? inArray(roomAttendance.membershipId, ids) : undefined)),
  ]);
  const working = new Set(timers.map((t) => t.m));
  const room = new Map(visits.map((v) => [v.m, v.roomId]));
  const now = Date.now();
  return people.map((p) => {
    // FR-9.1 precedence: In meeting (Module 11) > Working > In room > Available > Away > Offline.
    let state: PresenceState = hub.deviceState(p.id, now);
    if (room.has(p.id)) state = 'in_room';
    if (working.has(p.id)) state = 'working';
    // FR-9.2: a manual state may only be less available than the automatic one — never shown while offline.
    if (p.dndUntil && p.dndUntil.getTime() > now && state !== 'offline') state = 'dnd';
    const textLive = p.statusText && (!p.statusExpiresAt || p.statusExpiresAt.getTime() > now);
    return {
      id: p.id, state, roomId: room.get(p.id) ?? null,
      statusText: textLive ? p.statusText : null,
      dndUntil: p.dndUntil && p.dndUntil.getTime() > now ? p.dndUntil.toISOString() : null,
      lastSeenAt: p.lastSeenAt?.toISOString() ?? null,
    };
  });
}

const sig = (p: Presence) => `${p.state}|${p.roomId}|${p.statusText}|${p.dndUntil}`;

/** Wires the hub: debounced single-member updates, a 30 s reconcile (timers stopped by jobs or the engine) and the disconnect sweep. */
export function startPresence(db: DB, hub: Hub) {
  const last = new Map<string, string>();
  const send = (orgId: string, rows: Presence[]) => {
    const changed = rows.filter((r) => last.get(r.id) !== sig(r));
    for (const r of changed) last.set(r.id, sig(r));
    if (changed.length) hub.emit(`org:${orgId}`, 'presence', changed);
  };
  hub.onPresence = (orgId, id) => { presenceOf(db, hub, orgId, [id]).then((rows) => send(orgId, rows)).catch((e) => console.error('presence', e)); };

  const tick = async () => {
    await sweepDisconnected(db, hub);
    for (const orgId of hub.connectedOrgs()) send(orgId, await presenceOf(db, hub, orgId));
    hub.prune();
  };
  const timer = setInterval(() => { tick().catch((e) => console.error('presence tick', e)); }, 30_000);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * FR-9.3 / §3.6.2: when all of a member's devices have been gone for 60 s, their open room visit closes
 * (reason "disconnected", at their last-seen time). Orgs with disconnect auto-pause also stop the timer.
 */
export async function sweepDisconnected(db: DB, hub: Hub, graceMs = 60_000) {
  const open = await db.select({ id: roomAttendance.id, m: roomAttendance.membershipId, orgId: roomAttendance.orgId })
    .from(roomAttendance).where(isNull(roomAttendance.leftAt)).limit(5000);
  const gone = open.filter((r) => hub.goneFor(r.m, graceMs));
  if (gone.length) {
    const closed = await db.update(roomAttendance)
      .set({ leftAt: sql`greatest(${roomAttendance.joinedAt}, coalesce((SELECT ${memberships.lastSeenAt} FROM ${memberships} WHERE ${memberships.id} = ${roomAttendance.membershipId}), now()))`, leaveReason: 'disconnected' })
      .where(and(inArray(roomAttendance.id, gone.map((g) => g.id)), isNull(roomAttendance.leftAt)))
      .returning({ orgId: roomAttendance.orgId, m: roomAttendance.membershipId });
    for (const orgId of new Set(closed.map((c) => c.orgId))) hub.emit(`org:${orgId}`, 'rooms:changed');
    for (const c of closed) hub.touch(c.orgId, c.m);
  }
  // Timers of people who really disconnected (not just "not seen since the server started").
  const running = await db.select({ m: timeEntries.membershipId, orgId: timeEntries.orgId }).from(timeEntries)
    .innerJoin(organizations, eq(organizations.id, timeEntries.orgId))
    .where(and(isNull(timeEntries.endedAt), eq(organizations.disconnectAutopause, true))).limit(5000);
  const stop = running.filter((r) => hub.sawDisconnect(r.m) && hub.goneFor(r.m, graceMs)).map((r) => r.m);
  if (stop.length) {
    await db.transaction((tx) => stopEntries(tx, inArray(timeEntries.membershipId, stop), 'disconnect',
      sql`coalesce((SELECT ${memberships.lastSeenAt} FROM ${memberships} WHERE ${memberships.id} = ${timeEntries.membershipId}), now())`));
    for (const r of running.filter((x) => stop.includes(x.m))) { hub.emit(`user:${r.m}`, 'timer'); hub.touch(r.orgId, r.m); }
  }
}
