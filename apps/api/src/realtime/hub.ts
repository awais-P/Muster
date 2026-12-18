// Module 9 — the in-memory real-time hub: who is connected (per device), knocks and admissions, and
// broadcasting. Socket.io is attached in index.ts; in tests the hub runs without it and records emits.
// One API instance for now (SCA-1); with several, this moves to Redis and the Socket.io Redis adapter.
import type { Server } from 'socket.io';
import { AWAY_AFTER_MS, KNOCK_TTL_MS } from '@muster/shared';

type Device = { active: boolean; lastActiveAt: number };
type Online = { orgId: string; devices: Map<string, Device>; offlineSince: number | null };
export type Knock = { membershipId: string; name: string; at: number };

export class Hub {
  io: Server | null = null;
  /** Members whose sockets were cut (recorded for tests). */
  kicked: string[] = [];
  /** Close every live connection of a member; they reconnect only if still allowed (handshake re-checks). */
  kick(membershipId: string) {
    if (this.io) this.io.in(`user:${membershipId}`).disconnectSockets(true);
    else this.kicked.push(membershipId);
  }
  readonly startedAt = Date.now();
  /** Emits recorded when no Socket.io server is attached (tests). */
  readonly sent: { to: string[]; event: string; data: unknown }[] = [];
  private online = new Map<string, Online>();
  private knocks = new Map<string, Map<string, Knock>>();
  private admitted = new Map<string, number>();
  /** Called (debounced) when someone's presence may have changed; set by the presence service. */
  onPresence: ((orgId: string, membershipId: string) => void) | null = null;

  emit(to: string | string[], event: string, data?: unknown) {
    const rooms = Array.isArray(to) ? to : [to];
    if (!rooms.length) return;
    if (this.io) this.io.to(rooms).emit(event, data);
    else if (this.sent.length < 1000) this.sent.push({ to: rooms, event, data });
  }

  // ── Devices (FR-9.3, 9.4) ──
  connect(orgId: string, membershipId: string, deviceId: string) {
    const o = this.online.get(membershipId) ?? { orgId, devices: new Map(), offlineSince: null };
    o.devices.set(deviceId, { active: true, lastActiveAt: Date.now() });
    o.offlineSince = null;
    this.online.set(membershipId, o);
    this.touch(orgId, membershipId);
  }
  disconnect(membershipId: string, deviceId: string) {
    const o = this.online.get(membershipId);
    if (!o) return;
    o.devices.delete(deviceId);
    if (!o.devices.size) o.offlineSince = Date.now();
    this.touch(o.orgId, membershipId);
  }
  /** Foreground and recent input, or background / idle. No screen, keyboard or URL data is ever sent. */
  activity(membershipId: string, deviceId: string, active: boolean) {
    const d = this.online.get(membershipId)?.devices.get(deviceId);
    if (!d) return;
    const changed = d.active !== active;
    d.active = active;
    if (active) d.lastActiveAt = Date.now();
    if (changed) this.touch(this.online.get(membershipId)!.orgId, membershipId);
  }
  /** Device-level state: the most available connected device wins (FR-9.4). */
  deviceState(membershipId: string, now = Date.now()): 'available' | 'away' | 'offline' {
    const o = this.online.get(membershipId);
    if (!o?.devices.size) return 'offline';
    // The app reports "active" only when it changes (it applies the AWAY_AFTER_MS idle rule itself), so a device
    // that said "active" stays available until it says otherwise or disconnects.
    for (const d of o.devices.values()) if (d.active) return 'available';
    void now;
    return 'away';
  }
  isConnected = (membershipId: string) => (this.online.get(membershipId)?.devices.size ?? 0) > 0;
  /** True once a device of theirs disconnected while this server was running. */
  sawDisconnect = (membershipId: string) => this.online.get(membershipId)?.offlineSince != null;
  /** People with no device for longer than `ms` (counting from server start for people never seen since). */
  goneFor(membershipId: string, ms: number, now = Date.now()) {
    const o = this.online.get(membershipId);
    if (o?.devices.size) return false;
    return now - (o?.offlineSince ?? this.startedAt) >= ms;
  }
  connectedOrgs() {
    const orgs = new Set<string>();
    for (const o of this.online.values()) if (o.devices.size) orgs.add(o.orgId);
    return orgs;
  }
  /** Forget people who have been gone for a long time (keeps the map small). */
  prune(now = Date.now()) {
    for (const [id, o] of this.online) if (!o.devices.size && o.offlineSince && now - o.offlineSince > 3600_000) this.online.delete(id);
    for (const [roomId, m] of this.knocks) {
      for (const [id, k] of m) if (now - k.at > KNOCK_TTL_MS) m.delete(id);
      if (!m.size) this.knocks.delete(roomId);
    }
    for (const [key, until] of this.admitted) if (until < now) this.admitted.delete(key);
  }

  private pending = new Map<string, ReturnType<typeof setTimeout>>();
  /** Recompute and broadcast one member's presence soon (debounced so bursts become one event). */
  touch(orgId: string, membershipId: string) {
    if (!this.onPresence || this.pending.has(membershipId)) return;
    const t = setTimeout(() => { this.pending.delete(membershipId); this.onPresence?.(orgId, membershipId); }, 150);
    t.unref?.();
    this.pending.set(membershipId, t);
  }

  // ── Knocks (FR-8.4): expire after 2 minutes; an admission is good for one join within 2 minutes ──
  knock(roomId: string, k: Knock) {
    const m = this.knocks.get(roomId) ?? new Map<string, Knock>();
    m.set(k.membershipId, k);
    this.knocks.set(roomId, m);
  }
  knocksFor(roomId: string, now = Date.now()) {
    const m = this.knocks.get(roomId);
    if (!m) return [];
    for (const [id, k] of m) if (now - k.at > KNOCK_TTL_MS) m.delete(id);
    return [...m.values()];
  }
  answerKnock(roomId: string, membershipId: string, admit: boolean, now = Date.now()) {
    const k = this.knocksFor(roomId, now).find((x) => x.membershipId === membershipId);
    if (!k) return false;
    this.knocks.get(roomId)!.delete(membershipId);
    if (admit) this.admitted.set(`${roomId}:${membershipId}`, now + KNOCK_TTL_MS);
    return true;
  }
  /** Uses up an admission (it lasts for one visit). */
  consumeAdmission(roomId: string, membershipId: string, now = Date.now()) {
    const key = `${roomId}:${membershipId}`;
    const until = this.admitted.get(key);
    this.admitted.delete(key);
    return until !== undefined && until >= now;
  }
}
