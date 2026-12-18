// Module 8 — one room: who is inside (FR-10.5), host controls (FR-8.3, 8.4, 8.7), chat with threads and
// pinned announcements (FR-8.8), settings, list and archive (FR-8.9), roll call for a window (FR-10.6).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Download, Lock, LockOpen, MessageSquare, Pin, PinOff, Settings, Trash2, UserMinus, Users, X } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { ROOM_ACCESS_LABEL, ROOM_KIND_LABEL } from '@muster/shared/client';
import { attendanceMeQuery } from '../../components/attendance';
import { Dialog } from '../../components/overlays';
import { PresenceAvatar, usePresence } from '../../components/presence';
import { Avatar, Badge, Button, Card, CardHeader, cx, EmptyState, Input, Notice, Select, Spinner } from '../../components/ui';
import { csvCell, todayIn, zonedInstant } from '../../lib/tz';
import { api, ApiError, errorMessage, unwrap } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { membersQuery } from '../../lib/queries';
import { on, toast, watchRoom } from '../../lib/realtime';
import { useShell } from './AppShell';
import NotFoundInline from './NotFoundInline';
import { AccessIcon, RoomDialog } from './RoomsPage';

const textarea = 'w-full rounded-lg bg-surface-1 border border-border-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft resize-none';
const timeOf = (d: string | Date | null) => (d ? new Date(d).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '');

export default function RoomPage() {
  const { org } = useShell();
  const slug = org.slug;
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const presence = usePresence(slug);
  const key = ['org', slug, 'room', id];
  // While someone is knocking, refetch now and then so expired knocks (2 min) drop off.
  const q = useQuery({ queryKey: key, queryFn: () => unwrap(api.o[':slug'].rooms[':id'].$get({ param: { slug, id } })), staleTime: 15_000,
    refetchInterval: (x) => (x.state.data?.knocks.length ? 20_000 : false) });
  const [dialog, setDialog] = useState<null | 'settings' | 'members'>(null);

  // Live updates for this room (chat, knocks, people) while the page is open.
  const canRead = q.data?.can.read;
  useEffect(() => { if (canRead) watchRoom(id); return () => watchRoom(null); }, [id, canRead]);

  const refresh = () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['org', slug, 'rooms'] }); };
  const p = { param: { slug, id } };
  const act = useMutation({
    mutationFn: async (a: { do: 'join' | 'leave' | 'knock' | 'lock' | 'unlock' | 'archive' | 'restore' } | { do: 'remove'; who: string } | { do: 'answer'; who: string; admit: boolean }): Promise<unknown> => {
      const r = api.o[':slug'].rooms[':id'];
      switch (a.do) {
        case 'join': return unwrap(r.join.$post(p));
        case 'leave': return unwrap(r.leave.$post(p));
        case 'knock': return unwrap(r.knock.$post(p));
        case 'lock': case 'unlock': return unwrap(r.lock.$post({ ...p, json: { locked: a.do === 'lock' } }));
        case 'archive': case 'restore': return unwrap(r.archive.$post({ ...p, json: { archived: a.do === 'archive' } }));
        case 'remove': return unwrap(r.remove.$post({ ...p, json: { membershipId: a.who } }));
        case 'answer': return unwrap(r.knocks[':memberId'].$post({ param: { slug, id, memberId: a.who }, json: { admit: a.admit } }));
      }
    },
    onSuccess: (_r, a) => {
      refresh();
      if (a.do === 'knock') toast('Knocked. A host has 2 minutes to let you in.');
      if (a.do === 'leave') navigate(`/o/${slug}/rooms`);
    },
    onError: (e, a) => { if (a.do === 'join' && e instanceof ApiError && e.code === 'KNOCK_REQUIRED') refresh(); },
  });
  // Admitted after knocking: walk straight in.
  useEffect(() => on(`knock:${id}`, (admit: boolean) => { if (admit) act.mutate({ do: 'join' }); }), [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isPending) return <div className="py-24 grid place-items-center"><Spinner /></div>;
  if (q.isError) return (q.error as ApiError).status === 404 ? <NotFoundInline what="Room" back={`/o/${slug}/rooms`} /> : <div className="p-8"><Notice tone="danger">{errorMessage(q.error)}</Notice></div>;
  const { room, participants, can, knocks, pinned, members } = q.data;

  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-8 space-y-5">
      <Link to={`/o/${slug}/rooms`} className="inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-text"><ArrowLeft className="size-4" />Rooms</Link>
      <header className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2"><span className="truncate">{room.name}</span><AccessIcon access={room.access} locked={room.isLocked} /></h1>
          <p className="text-[13px] text-muted mt-0.5">
            {ROOM_KIND_LABEL[room.kind]} · {ROOM_ACCESS_LABEL[room.access]}{room.teamName ? ` · ${room.teamName}` : ''}{room.maxParticipants ? ` · up to ${room.maxParticipants}` : ''}
            {room.isLocked && <span className="text-warning"> · Locked</span>}{room.isArchived && <span className="text-warning"> · Archived (read-only)</span>}
          </p>
          {room.description && <p className="text-[13px] text-text/80 mt-1">{room.description}</p>}
        </div>
        {!room.isArchived && (can.here
          ? <Button variant="secondary" size="sm" loading={act.isPending && act.variables?.do === 'leave'} onClick={() => act.mutate({ do: 'leave' })}>Leave room</Button>
          : can.enter ? <Button size="sm" loading={act.isPending && act.variables?.do === 'join'} onClick={() => act.mutate({ do: 'join' })}>Join room</Button>
          : <Button size="sm" variant="secondary" loading={act.isPending && act.variables?.do === 'knock'} onClick={() => act.mutate({ do: 'knock' })}>Knock</Button>)}
        {can.host && !room.isArchived && (
          <Button variant="ghost" size="sm" onClick={() => act.mutate({ do: room.isLocked ? 'unlock' : 'lock' })}>
            {room.isLocked ? <><LockOpen className="size-4" />Unlock</> : <><Lock className="size-4" />Lock</>}
          </Button>
        )}
        {can.admin && <>
          <Button variant="ghost" size="sm" onClick={() => setDialog('members')}><Users className="size-4" />List</Button>
          <Button variant="ghost" size="sm" onClick={() => setDialog('settings')}><Settings className="size-4" />Settings</Button>
          <Button variant="ghost" size="sm" onClick={() => act.mutate({ do: room.isArchived ? 'restore' : 'archive' })}>{room.isArchived ? 'Restore' : 'Archive'}</Button>
        </>}
      </header>
      {act.isError && <Notice tone={(act.error as ApiError).code === 'KNOCK_REQUIRED' ? 'info' : 'danger'}>{errorMessage(act.error)}</Notice>}

      <div className="grid gap-5 lg:grid-cols-[1fr_320px] items-start">
        <div className="space-y-5 min-w-0">
          {pinned.length > 0 && (
            <Card className="p-4 border-accent/40">
              <p className="text-[11.5px] uppercase tracking-wider text-accent-text flex items-center gap-1.5 mb-2"><Pin className="size-3.5" />Announcements</p>
              <ul className="space-y-2">
                {pinned.map((m) => <li key={m.id} className="text-[13.5px]"><span className="whitespace-pre-wrap">{m.body}</span><span className="block text-[11.5px] text-faint">{m.authorName} · {relativeTime(m.createdAt as unknown as string)}</span></li>)}
              </ul>
            </Card>
          )}
          {can.read ? <Chat slug={slug} roomId={id} canPost={can.post} canAdmin={can.admin} me={org.membershipId} />
            : <Card><EmptyState icon={<Lock className="size-5" />} title="Chat is for people on this room’s list">Knock to ask a host to let you in.</EmptyState></Card>}
        </div>

        <aside className="space-y-5">
          <Card>
            <CardHeader title={`Inside now · ${participants.length}`} description="Live roll call: who is here and since when." />
            {!participants.length ? <p className="px-5 pb-5 text-[13px] text-faint">Nobody is here.</p> : (
              <ul className="divide-y divide-border">
                {participants.map((x) => (
                  <li key={x.id} className="flex items-center gap-2.5 px-5 py-2.5 text-[13px]">
                    <PresenceAvatar name={x.name} state={presence.get(x.id)?.state} size={28} />
                    <span className="flex-1 min-w-0">
                      <span className="block truncate font-medium">{x.name}{x.id === org.membershipId ? ' (you)' : ''}</span>
                      {x.joinedAt && <span className="block text-[11.5px] text-faint">since {timeOf(x.joinedAt as unknown as string)}</span>}
                    </span>
                    {can.host && x.id !== org.membershipId && (
                      <button className="p-1.5 rounded-md text-faint hover:text-danger hover:bg-danger-soft cursor-pointer" title={`Remove ${x.name}`} aria-label={`Remove ${x.name}`}
                        onClick={() => act.mutate({ do: 'remove', who: x.id })}><UserMinus className="size-4" /></button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {can.host && knocks.length > 0 && (
            <Card className="border-warning/40">
              <CardHeader title="Knocking" description="Let them in for this visit, or decline. Knocks expire after 2 minutes." />
              <ul className="divide-y divide-border">
                {knocks.map((k) => (
                  <li key={k.membershipId} className="flex items-center gap-2 px-5 py-2.5 text-[13px]">
                    <Avatar name={k.name} size={26} />
                    <span className="flex-1 truncate">{k.name}</span>
                    <Button size="sm" onClick={() => act.mutate({ do: 'answer', who: k.membershipId, admit: true })}><Check className="size-4" />Let in</Button>
                    <button className="p-1.5 rounded-md text-faint hover:text-danger cursor-pointer" aria-label={`Decline ${k.name}`} onClick={() => act.mutate({ do: 'answer', who: k.membershipId, admit: false })}><X className="size-4" /></button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {can.rollCall && <RollCall slug={slug} roomId={id} />}
        </aside>
      </div>

      {dialog === 'settings' && <RoomDialog slug={slug} room={room} onClose={() => setDialog(null)} />}
      {dialog === 'members' && <ListDialog slug={slug} roomId={id} current={members} onClose={() => setDialog(null)} />}
    </div>
  );
}

function Chat({ slug, roomId, canPost, canAdmin, me }: { slug: string; roomId: string; canPost: boolean; canAdmin: boolean; me: string }) {
  const [thread, setThread] = useState<string | null>(null);
  const key = ['org', slug, 'room', roomId, 'messages', 'top'];
  const q = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => unwrap(api.o[':slug'].rooms[':id'].messages.$get({ param: { slug, id: roomId }, query: pageParam ? { before: pageParam } : {} })),
    initialPageParam: '' as string,
    getNextPageParam: (last) => (last.more && last.messages[0] ? new Date(last.messages[0].createdAt as unknown as string).toISOString() : undefined),
  });
  const messages = useMemo(() => [...(q.data?.pages ?? [])].reverse().flatMap((p) => p.messages), [q.data]);
  const open = messages.find((m) => m.id === thread);
  // Start at the newest message; follow new ones only if the reader is already near the bottom.
  const box = useRef<HTMLDivElement>(null);
  const newest = messages[messages.length - 1]?.id;
  const stick = useRef(true);
  useLayoutEffect(() => { const b = box.current; if (b && stick.current) b.scrollTop = b.scrollHeight; }, [newest]);
  return (
    <Card className="flex flex-col">
      <CardHeader title="Chat" description="Messages up to 4,000 characters. Reply to start a thread." />
      <div ref={box} onScroll={(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80; }} className="px-5 pb-3 space-y-3 max-h-[52vh] overflow-y-auto">
        {q.hasNextPage && <button className="text-[12.5px] text-accent-text hover:underline cursor-pointer" onClick={() => void q.fetchNextPage()}>Load older messages</button>}
        {q.isPending ? <Spinner /> : !messages.length ? <p className="text-[13px] text-faint py-6 text-center">No messages yet. Say hello.</p>
          : messages.map((m) => <Message key={m.id} m={m} slug={slug} roomId={roomId} canAdmin={canAdmin} me={me} onThread={() => setThread(m.id)} />)}
      </div>
      {canPost && <Composer slug={slug} roomId={roomId} canAnnounce={canAdmin} />}
      {open && (
        <Dialog open onClose={() => setThread(null)} title="Thread" width={560}>
          <Thread slug={slug} roomId={roomId} root={open} canPost={canPost} canAdmin={canAdmin} me={me} />
        </Dialog>
      )}
    </Card>
  );
}

type Msg = { id: string; body: string; authorName: string | null; authorId: string | null; createdAt: unknown; replies: number; isAnnouncement: boolean; parentId: string | null };

function Message({ m, slug, roomId, canAdmin, me, onThread }: { m: Msg; slug: string; roomId: string; canAdmin: boolean; me: string; onThread?: () => void }) {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ['org', slug, 'room', roomId] });
  const del = useMutation({ mutationFn: () => unwrap(api.o[':slug'].rooms[':id'].messages[':mid'].$delete({ param: { slug, id: roomId, mid: m.id } })), onSuccess: done });
  const pin = useMutation({ mutationFn: (pinned: boolean) => unwrap(api.o[':slug'].rooms[':id'].messages[':mid'].pin.$post({ param: { slug, id: roomId, mid: m.id }, json: { pinned } })), onSuccess: done });
  return (
    <div className="group flex gap-2.5">
      <Avatar name={m.authorName ?? '?'} size={28} />
      <div className="min-w-0 flex-1">
        <p className="text-[12px]"><span className="font-medium text-text">{m.authorName ?? 'Former member'}</span> <span className="text-faint">{relativeTime(m.createdAt as string)}</span>
          {m.isAnnouncement && <Badge tone="accent" className="ml-1.5 h-4.5 text-[10px]">Pinned</Badge>}</p>
        <p className="text-[13.5px] whitespace-pre-wrap break-words">{m.body}</p>
        <div className="flex items-center gap-3 mt-0.5 text-[12px]">
          {onThread && <button className="text-muted hover:text-text inline-flex items-center gap-1 cursor-pointer" onClick={onThread}><MessageSquare className="size-3.5" />{m.replies ? `${m.replies} ${m.replies === 1 ? 'reply' : 'replies'}` : 'Reply'}</button>}
          {canAdmin && !m.parentId && <button className="text-faint hover:text-text opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 cursor-pointer" onClick={() => pin.mutate(!m.isAnnouncement)}>
            {m.isAnnouncement ? <><PinOff className="size-3.5" />Unpin</> : <><Pin className="size-3.5" />Pin</>}</button>}
          {(canAdmin || m.authorId === me) && <button className="text-faint hover:text-danger opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 cursor-pointer" onClick={() => del.mutate()}><Trash2 className="size-3.5" />Delete</button>}
        </div>
      </div>
    </div>
  );
}

function Thread({ slug, roomId, root, canPost, canAdmin, me }: { slug: string; roomId: string; root: Msg; canPost: boolean; canAdmin: boolean; me: string }) {
  const q = useQuery({
    queryKey: ['org', slug, 'room', roomId, 'messages', 'thread', root.id],
    queryFn: () => unwrap(api.o[':slug'].rooms[':id'].messages.$get({ param: { slug, id: roomId }, query: { parentId: root.id } })),
  });
  return (
    <div className="space-y-3">
      <Message m={root} slug={slug} roomId={roomId} canAdmin={canAdmin} me={me} />
      <div className="pl-9 space-y-3 border-l border-border ml-3.5">
        {q.isPending ? <Spinner /> : q.data?.messages.map((m) => <Message key={m.id} m={m} slug={slug} roomId={roomId} canAdmin={canAdmin} me={me} />)}
      </div>
      {canPost && <Composer slug={slug} roomId={roomId} parentId={root.id} canAnnounce={false} />}
    </div>
  );
}

function Composer({ slug, roomId, parentId, canAnnounce }: { slug: string; roomId: string; parentId?: string; canAnnounce: boolean }) {
  const qc = useQueryClient();
  const [body, setBody] = useState('');
  const [announce, setAnnounce] = useState(false);
  const send = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].rooms[':id'].messages.$post({ param: { slug, id: roomId }, json: { body, ...(parentId ? { parentId } : {}), ...(announce ? { isAnnouncement: true } : {}) } })),
    onSuccess: () => { setBody(''); setAnnounce(false); void qc.invalidateQueries({ queryKey: ['org', slug, 'room', roomId] }); },
  });
  return (
    <form className="border-t border-border p-3 space-y-2" onSubmit={(e) => { e.preventDefault(); if (body.trim() && !send.isPending) send.mutate(); }}>
      <textarea rows={2} value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)} className={textarea} placeholder={parentId ? 'Reply…' : 'Message the room…'} aria-label={parentId ? 'Reply' : 'Message'}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (body.trim() && !send.isPending) send.mutate(); } }} />
      <div className="flex items-center gap-3">
        {canAnnounce && <label className="flex items-center gap-1.5 text-[12.5px] text-muted cursor-pointer"><input type="checkbox" checked={announce} onChange={(e) => setAnnounce(e.target.checked)} />Pin as announcement</label>}
        <span className="flex-1 text-[11.5px] text-faint text-right">{body.length > 3500 ? `${4000 - body.length} left · ` : ''}Enter to send, Shift+Enter for a new line</span>
        <Button size="sm" type="submit" loading={send.isPending} disabled={!body.trim()}>Send</Button>
      </div>
      {send.isError && <p className="text-[12.5px] text-danger">{errorMessage(send.error)}</p>}
    </form>
  );
}

function ListDialog({ slug, roomId, current, onClose }: { slug: string; roomId: string; current: { id: string; role: 'host' | 'member' }[]; onClose: () => void }) {
  const qc = useQueryClient();
  const people = (useQuery(membersQuery(slug)).data?.members ?? []).filter((m) => m.status === 'active');
  const [roles, setRoles] = useState<Record<string, '' | 'host' | 'member'>>(() => Object.fromEntries(current.map((c) => [c.id, c.role])));
  const [q, setQ] = useState('');
  const save = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].rooms[':id'].members.$put({ param: { slug, id: roomId }, json: {
      members: Object.entries(roles).filter(([, r]) => r).map(([membershipId, role]) => ({ membershipId, role: role as 'host' | 'member' })),
    } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['org', slug, 'room', roomId] }); onClose(); },
  });
  const shown = people.filter((p) => !q || p.fullName.toLowerCase().includes(q.toLowerCase()));
  return (
    <Dialog open onClose={onClose} title="Room list" description="People on the list can join restricted and private rooms. Hosts can lock the room, let knockers in and remove people." width={520}>
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" aria-label="Search people" className="mb-3" />
      <ul className="max-h-80 overflow-y-auto divide-y divide-border border border-border rounded-lg">
        {shown.map((p) => (
          <li key={p.id} className="flex items-center gap-2.5 px-3 py-2 text-[13px]">
            <Avatar name={p.fullName} size={26} /><span className="flex-1 truncate">{p.fullName}</span>
            <Select aria-label={`${p.fullName} on this room`} className="w-auto! h-8 text-[12.5px]" value={roles[p.id] ?? ''} onChange={(e) => setRoles((r) => ({ ...r, [p.id]: e.target.value as '' | 'host' | 'member' }))}>
              <option value="">Not listed</option><option value="member">Member</option><option value="host">Host</option>
            </Select>
          </li>
        ))}
      </ul>
      {save.isError && <Notice tone="danger" className="mt-3">{errorMessage(save.error)}</Notice>}
      <div className="flex justify-end gap-2 mt-4">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button loading={save.isPending} onClick={() => save.mutate()}>Save list</Button>
      </div>
    </Dialog>
  );
}

/** FR-10.6: present / late / absent for a window (default: today from the start of work until now). */
function RollCall({ slug, roomId }: { slug: string; roomId: string }) {
  const hours = useQuery(attendanceMeQuery(slug)).data?.hours;
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const [win, setWin] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    if (win || !hours) return;
    // Today's working hours; before work starts, the last hour. The window runs to the end of work (not "now"),
    // so people who join after the page opened still count.
    const now = new Date(), day = todayIn(hours.tz, now);
    const start = zonedInstant(day, hours.workStart, hours.tz), end = zonedInstant(day, hours.workEnd, hours.tz);
    const from = start < now ? start : new Date(now.getTime() - 3600_000);
    setWin({ from: local(from), to: local(end > now && end > from ? end : new Date(now.getTime() + 3600_000)) });
  }, [hours, win]);
  const q = useQuery({
    queryKey: ['org', slug, 'room', roomId, 'roll-call', win],
    refetchInterval: 60_000,
    enabled: !!win,
    queryFn: () => unwrap(api.o[':slug'].rooms[':id']['roll-call'].$get({ param: { slug, id: roomId }, query: { from: new Date(win!.from).toISOString(), to: new Date(win!.to).toISOString() } })),
  });
  const tone = { present: 'text-success', late: 'text-warning', absent: 'text-danger' } as const;
  function csv() {
    const rows = q.data!.rows;
    const esc = csvCell;
    const text = [['Name', 'Status', 'Expected', 'First join', 'Minutes inside'], ...rows.map((r) => [r.name, r.status, r.expected ? 'yes' : 'guest', r.firstJoinAt ? new Date(r.firstJoinAt as unknown as string).toLocaleString() : '', Math.round(r.seconds / 60)])]
      .map((r) => r.map(esc).join(',')).join('\r\n');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })), download: `roll-call-${win!.from.slice(0, 10)}.csv` });
    a.click(); URL.revokeObjectURL(a.href);
  }
  return (
    <Card>
      <CardHeader title="Roll call" description="Expected people (the room’s list, or its team) for a time window." action={q.data?.rows.length ? <button onClick={csv} className="p-1.5 rounded-md text-muted hover:text-text cursor-pointer" aria-label="Download roll call as CSV"><Download className="size-4" /></button> : undefined} />
      {win && (
        <div className="px-5 pb-3 grid grid-cols-2 gap-2">
          <Input type="datetime-local" aria-label="From" value={win.from} onChange={(e) => setWin((w) => w && { ...w, from: e.target.value })} className="h-8 text-[12px]" />
          <Input type="datetime-local" aria-label="To" value={win.to} onChange={(e) => setWin((w) => w && { ...w, to: e.target.value })} className="h-8 text-[12px]" />
        </div>
      )}
      {q.isError ? <p className="px-5 pb-4 text-[12.5px] text-danger">{errorMessage(q.error)}</p>
        : !q.data ? <div className="pb-4 grid place-items-center"><Spinner /></div>
        : !q.data.rows.length ? <p className="px-5 pb-4 text-[13px] text-faint">Nobody is expected and nobody came. Add people to the room’s list or give it a team.</p>
        : (
          <ul className="divide-y divide-border">
            {q.data.rows.map((r) => (
              <li key={r.id} className="flex items-center gap-2 px-5 py-2 text-[13px]">
                <span className="flex-1 truncate">{r.name}{!r.expected && <span className="text-faint"> · guest</span>}</span>
                <span className="text-[11.5px] text-faint tabular-nums">{r.firstJoinAt ? timeOf(r.firstJoinAt as unknown as string) : ''}</span>
                <span className={cx('w-14 text-right text-[12px] font-medium capitalize', tone[r.status])}>{r.status}</span>
              </li>
            ))}
          </ul>
        )}
      {q.data && <p className="px-5 py-2.5 text-[11.5px] text-faint border-t border-border">Late = first join more than {q.data.graceMinutes} minutes after the start.</p>}
    </Card>
  );
}
