// Module 9 — presence in the UI. One query, kept fresh by socket "presence" events (lib/realtime.ts).
// Colour is never the only signal (UI-3): every dot has a label.
import { useMemo, useState } from 'react';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, Check, MessageSquareText } from 'lucide-react';
import { PRESENCE_LABEL, type PresenceState } from '@muster/shared/client';
import { api, errorMessage, unwrap } from '../lib/api';
import { relativeTime } from '../lib/format';
import { Menu, MenuItem } from './overlays';
import { Avatar, Button, cx, Input } from './ui';

const fetchPresence = (slug: string) => unwrap(api.o[':slug'].presence.$get({ param: { slug } }));
export type PresenceRow = Awaited<ReturnType<typeof fetchPresence>>['members'][number];

export const presenceQuery = (slug: string) => queryOptions({
  queryKey: ['org', slug, 'presence'],
  queryFn: () => fetchPresence(slug),
  staleTime: 60_000,
  refetchInterval: 120_000, // safety net; sockets deliver changes as they happen
});

export function usePresence(slug: string) {
  const q = useQuery(presenceQuery(slug));
  return useMemo(() => new Map((q.data?.members ?? []).map((m) => [m.id, m])), [q.data]);
}

const DOT: Record<PresenceState, string> = {
  in_meeting: 'bg-danger', working: 'bg-success', in_room: 'bg-accent', available: 'bg-success/80',
  dnd: 'bg-danger', away: 'bg-warning', offline: 'bg-transparent border-[1.5px] border-faint',
};

export function PresenceDot({ state, className, ring = true }: { state: PresenceState; className?: string; ring?: boolean }) {
  return <span role="img" aria-label={PRESENCE_LABEL[state]} title={PRESENCE_LABEL[state]}
    className={cx('inline-block size-2.5 rounded-full shrink-0', DOT[state], ring && 'ring-2 ring-surface-1', className)} />;
}

/** Avatar with a presence dot in the corner. */
export function PresenceAvatar({ name, state, size = 30 }: { name: string; state?: PresenceState; size?: number }) {
  return (
    <span className="relative shrink-0 inline-flex">
      <Avatar name={name} size={size} />
      {state && <PresenceDot state={state} className="absolute -bottom-0.5 -right-0.5" />}
    </span>
  );
}

export function PresenceLabel({ p }: { p: PresenceRow | undefined }) {
  if (!p) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-muted min-w-0">
      <PresenceDot state={p.state} ring={false} />
      <span className="truncate">
        {p.state === 'offline' && p.lastSeenAt ? `Last seen ${relativeTime(p.lastSeenAt)}` : PRESENCE_LABEL[p.state]}
        {p.statusText && <span className="text-faint"> · {p.statusText}</span>}
      </span>
    </span>
  );
}

const DND = [{ label: '30 minutes', min: 30 }, { label: '1 hour', min: 60 }, { label: '2 hours', min: 120 }, { label: '4 hours', min: 240 }];

/** FR-9.2 my status: Do not disturb for a while, and a status message that expires. */
export function StatusMenu({ slug, me }: { slug: string; me: string }) {
  const qc = useQueryClient();
  const mine = usePresence(slug).get(me);
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: (json: { text?: string | null; textMinutes?: number | null; dndMinutes?: number | null }) =>
      unwrap(api.o[':slug'].presence.status.$put({ param: { slug }, json })),
    onSuccess: (r) => qc.setQueryData(presenceQuery(slug).queryKey, (old) => old && { members: old.members.map((m) => (m.id === r.presence.id ? r.presence : m)) }),
  });
  const state: PresenceState = mine?.state ?? 'available';
  return (
    <Menu trigger={({ toggle, open, id }) => (
      <button onClick={toggle} aria-expanded={open} aria-controls={id} aria-haspopup="menu"
        className="w-full flex items-center gap-2 h-8 px-2 rounded-lg text-[12.5px] text-muted hover:text-text hover:bg-surface-3 cursor-pointer">
        <PresenceDot state={state} ring={false} />
        <span className="truncate flex-1 text-left">{PRESENCE_LABEL[state]}{mine?.statusText ? ` · ${mine.statusText}` : ''}</span>
        {mine?.dndUntil && <BellOff className="size-3.5 text-danger" aria-label="Do not disturb" />}
      </button>
    )}>
      {(close) => (
        <div className="w-64">
          <p className="px-2.5 pt-1 pb-1.5 text-[11px] uppercase tracking-wider text-faint">Do not disturb</p>
          {mine?.dndUntil ? (
            <MenuItem onSelect={() => { save.mutate({ dndMinutes: null }); close(); }}><Check className="size-4 text-success" />Turn off (until {new Date(mine.dndUntil).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })})</MenuItem>
          ) : DND.map((d) => (
            <MenuItem key={d.min} onSelect={() => { save.mutate({ dndMinutes: d.min }); close(); }}><BellOff className="size-4 text-muted" />For {d.label}</MenuItem>
          ))}
          <div className="h-px bg-border my-1.5" />
          <p className="px-2.5 pb-1.5 text-[11px] uppercase tracking-wider text-faint">Status message</p>
          <form className="px-1.5 pb-1.5 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); save.mutate({ text: text.trim() || null, textMinutes: 240 }); setText(''); close(); }}>
            <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={100} placeholder={mine?.statusText ?? 'In a client call…'} aria-label="Status message (clears after 4 hours)" className="h-8 text-[13px]" />
            <Button size="sm" type="submit"><MessageSquareText className="size-4" /></Button>
          </form>
          {mine?.statusText && <MenuItem onSelect={() => { save.mutate({ text: null }); close(); }}>Clear “{mine.statusText}”</MenuItem>}
          {save.isError && <p className="px-2.5 py-1 text-[12px] text-danger">{errorMessage(save.error)}</p>}
          <p className="px-2.5 pt-1 text-[11px] text-faint">Messages clear after 4 hours. Your automatic state comes from your timer, room and activity.</p>
        </div>
      )}
    </Menu>
  );
}
