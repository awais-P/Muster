// Socket.io server (same process as the API, spec §3.2.2). The access token is checked during the
// handshake; the server decides which socket rooms a connection may join (spec §3.7).
import type { Server as HttpServer } from 'node:http';
import { and, eq } from 'drizzle-orm';
import { verify } from 'hono/jwt';
import { Server, type Socket } from 'socket.io';
import type { Role } from '@muster/shared';
import type { Deps } from '../context';
import { memberships, organizations } from '../db/schema';
import { canReadRoom } from '../modules/rooms/access';

type Data = { orgId: string; membershipId: string; role: Role; watching: string | null; sid: string };
type S = Socket<Record<string, (...a: any[]) => void>, Record<string, (...a: any[]) => void>, Record<string, never>, Data>;

export function attachSockets(http: HttpServer, deps: Deps) {
  const { db, hub } = deps;
  // FR-9.3: ping every 25 s, give up after 35 s more → a silent device is offline after ~60 s.
  const io = new Server(http, { path: '/socket.io', serveClient: false, pingInterval: 25_000, pingTimeout: 35_000, maxHttpBufferSize: 16_384 });
  hub.io = io;

  io.use(async (socket: S, next) => {
    try {
      const { token, slug } = (socket.handshake.auth ?? {}) as { token?: string; slug?: string };
      if (!token || !slug) return next(new Error('UNAUTHENTICATED'));
      const payload = await verify(token, deps.config.jwtSecret, 'HS256');
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string' || deps.revokedSessions.has(payload.sid)) return next(new Error('UNAUTHENTICATED'));
      const [m] = await db.select({ id: memberships.id, role: memberships.role, orgId: organizations.id }).from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .where(and(eq(organizations.slug, slug), eq(memberships.userId, payload.sub), eq(memberships.status, 'active'))).limit(1);
      if (!m) return next(new Error('NOT_FOUND'));
      socket.data = { orgId: m.orgId, membershipId: m.id, role: m.role, watching: null, sid: payload.sid };
      next();
    } catch {
      next(new Error('UNAUTHENTICATED'));
    }
  });

  io.on('connection', (socket: S) => {
    const { orgId, membershipId } = socket.data;
    const seen = () => db.update(memberships).set({ lastSeenAt: new Date() }).where(eq(memberships.id, membershipId)).catch(() => undefined);
    void socket.join([`org:${orgId}`, `user:${membershipId}`]);
    hub.connect(orgId, membershipId, socket.id);
    void seen();

    // FR-9.1 Away: the app reports only "active" or "not active" — no screen, keyboard or URL data (FR-9.3).
    socket.on('activity', (active: unknown) => hub.activity(membershipId, socket.id, active === true));
    // Watch one room's live updates (chat, knocks, participants) — only if allowed to read it.
    socket.on('room:watch', async (roomId: unknown, ack: unknown) => {
      const reply = typeof ack === 'function' ? (ack as (ok: boolean) => void) : () => undefined;
      if (socket.data.watching) void socket.leave(`room:${socket.data.watching}`);
      socket.data.watching = null;
      if (typeof roomId !== 'string' || !/^[0-9a-f-]{36}$/i.test(roomId)) return reply(false);
      const ok = await canReadRoom(db, orgId, { id: membershipId, role: socket.data.role }, roomId).catch(() => false);
      if (ok) { void socket.join(`room:${roomId}`); socket.data.watching = roomId; }
      reply(ok);
    });
    socket.on('room:unwatch', () => {
      if (socket.data.watching) void socket.leave(`room:${socket.data.watching}`);
      socket.data.watching = null;
    });
    socket.on('disconnect', () => {
      hub.disconnect(membershipId, socket.id);
      if (!hub.isConnected(membershipId)) void seen();
    });
  });

  // A revoked session (sign-out, password reset, "sign out everywhere") loses its live connection too.
  const sweep = setInterval(() => {
    for (const sk of io.sockets.sockets.values()) if (deps.revokedSessions.has((sk as S).data.sid)) sk.disconnect(true);
  }, 30_000);
  sweep.unref();
  io.engine.on('close', () => clearInterval(sweep));
  return io;
}

/** After a room's access changes: sockets watching it that may no longer read it stop receiving its events. */
export async function recheckWatchers(deps: Pick<Deps, 'db' | 'hub'>, roomId: string) {
  const io = deps.hub.io;
  if (!io) return;
  for (const sk of await io.in(`room:${roomId}`).fetchSockets()) {
    const d = sk.data as Data;
    const ok = await canReadRoom(deps.db, d.orgId, { id: d.membershipId, role: d.role }, roomId).catch(() => false);
    if (!ok) sk.leave(`room:${roomId}`);
  }
}
