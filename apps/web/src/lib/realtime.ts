// Module 9 — one Socket.io connection per tab, loaded after the app shell (it is not in the first-load bundle).
// Server events become cache updates; the server decides which socket rooms we are in.
// We only ever report "active" or "not active" (FR-9.3): no screen, keyboard or URL data.
import { useEffect, useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { Socket } from 'socket.io-client';
import { AWAY_AFTER_MS } from '@muster/shared/client';
import { getAccessToken, refreshAccessToken } from './api';

type Handler = (data: any) => void;
const handlers = new Map<string, Set<Handler>>();
let socket: Socket | null = null;
let slugNow = '';
let watching: string | null = null;
let active = true;
/** Bumped on every (re)connect so a slow dynamic import never opens a second socket. */
let gen = 0;

export function on(event: string, fn: Handler) {
  const set = handlers.get(event) ?? new Set();
  set.add(fn);
  handlers.set(event, set);
  return () => { set.delete(fn); };
}
const fire = (event: string, data?: unknown) => handlers.get(event)?.forEach((fn) => fn(data));

// ── Connection state (for a small "reconnecting" hint) ──
let connected = false;
const subs = new Set<() => void>();
const setConnected = (v: boolean) => { connected = v; subs.forEach((f) => f()); };
export const useConnected = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => connected);

async function connect(slug: string) {
  const g = ++gen;
  const { io } = await import('socket.io-client');
  if (g !== gen || slugNow !== slug) return;
  const s = io({ path: '/socket.io', transports: ['websocket'], auth: (cb) => cb({ token: getAccessToken(), slug }) });
  socket = s;
  let retried = false;
  s.on('connect', () => {
    retried = false;
    setConnected(true);
    s.emit('activity', active);
    if (watching) s.emit('room:watch', watching);
    fire('connected');
  });
  s.on('disconnect', () => setConnected(false));
  // Handshake refused (expired token): refresh it and try again; Socket.io does not retry these on its own.
  s.on('connect_error', async (err) => {
    setConnected(false);
    // Once per failure streak: if a fresh token is refused too (e.g. removed from the org), stop; polling still works.
    if (err.message === 'UNAUTHENTICATED' && !retried && (await refreshAccessToken())) { retried = true; setTimeout(() => { if (socket === s) s.connect(); }, 500); }
  });
  s.onAny((event: string, data: unknown) => fire(event, data));
}

function disconnect() {
  gen++;
  socket?.disconnect();
  socket = null;
  slugNow = '';
  setConnected(false);
}

export function watchRoom(roomId: string | null) {
  watching = roomId;
  if (!socket?.connected) return;
  if (roomId) socket.emit('room:watch', roomId);
  else socket.emit('room:unwatch');
}

/** Active = tab visible and some input within the last 10 minutes. Sent only when it changes. */
function trackActivity() {
  let idle: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  const set = (v: boolean) => { if (v !== active) { active = v; socket?.emit('activity', v); } };
  const poke = () => {
    const now = Date.now();
    if (now - last < 5000 && active) return; // throttle
    last = now;
    if (document.visibilityState === 'visible') set(true);
    clearTimeout(idle);
    idle = setTimeout(() => set(false), AWAY_AFTER_MS);
  };
  const vis = () => (document.visibilityState === 'visible' ? poke() : set(false));
  const evs = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
  evs.forEach((e) => window.addEventListener(e, poke, { passive: true }));
  document.addEventListener('visibilitychange', vis);
  poke();
  return () => {
    clearTimeout(idle);
    evs.forEach((e) => window.removeEventListener(e, poke));
    document.removeEventListener('visibilitychange', vis);
  };
}

/** Mounted once by the app shell: connects for this org and keeps the query cache in sync with server events. */
export function useRealtime(slug: string, qc: QueryClient) {
  useEffect(() => {
    if (slugNow !== slug) { disconnect(); if (slug) { slugNow = slug; void connect(slug); } }
    const stopActivity = trackActivity();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    // Bursts of events become one refetch.
    const soon = (key: unknown[], ms = 250) => {
      const k = JSON.stringify(key);
      if (timers.has(k)) return;
      timers.set(k, setTimeout(() => { timers.delete(k); void qc.invalidateQueries({ queryKey: key }); }, ms));
    };
    const offs = [
      on('presence', (rows: { id: string }[]) => {
        qc.setQueryData(['org', slug, 'presence'], (old: { members: { id: string }[] } | undefined) => {
          if (!old) return old;
          const next = new Map(old.members.map((m) => [m.id, m]));
          for (const r of rows) next.set(r.id, r);
          return { members: [...next.values()] };
        });
        soon(['org', slug, 'dashboard', 'board'], 1500);
      }),
      on('rooms:changed', () => { soon(['org', slug, 'rooms']); }),
      on('notification:new', () => soon(['org', slug, 'notifications'], 50)),
      on('notification:read', () => soon(['org', slug, 'notifications'], 50)),
      on('room:updated', (d: { roomId: string }) => soon(['org', slug, 'room', d.roomId])),
      on('room:knock', (d: { roomId: string }) => soon(['org', slug, 'room', d.roomId])),
      on('room:message', (d: { roomId: string }) => soon(['org', slug, 'room', d.roomId, 'messages'], 100)),
      on('room:removed', (d: { roomId: string; roomName: string }) => { toast(`You were taken out of ${d.roomName}`); soon(['org', slug, 'rooms']); soon(['org', slug, 'room', d.roomId]); }),
      on('room:knock_answer', (d: { roomId: string; roomName: string; admit: boolean }) => {
        toast(d.admit ? `You can come into ${d.roomName} now` : `Your knock on ${d.roomName} was declined`);
        fire(`knock:${d.roomId}`, d.admit);
      }),
      on('timer', () => soon(['org', slug, 'timer'], 50)),
      on('attendance', () => soon(['org', slug, 'attendance'], 50)),
      on('connected', () => { soon(['org', slug, 'presence']); soon(['org', slug, 'rooms']); soon(['org', slug, 'timer']); soon(['org', slug, 'notifications']); }),
    ];
    return () => { offs.forEach((o) => o()); stopActivity(); timers.forEach(clearTimeout); };
  }, [slug, qc]);
  useEffect(() => () => disconnect(), []);
}

// ── Tiny toasts (no library) ──
type Toast = { id: number; text: string };
let toasts: Toast[] = [];
const toastSubs = new Set<() => void>();
export function toast(text: string) {
  const t = { id: Date.now() + Math.random(), text };
  toasts = [...toasts.slice(-2), t];
  toastSubs.forEach((f) => f());
  setTimeout(() => { toasts = toasts.filter((x) => x.id !== t.id); toastSubs.forEach((f) => f()); }, 5000);
}
export const useToasts = () => useSyncExternalStore((f) => { toastSubs.add(f); return () => toastSubs.delete(f); }, () => toasts);
