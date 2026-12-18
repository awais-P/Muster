// Module 8 — FR-8.5 rooms dashboard: tiles with live avatars of who is inside; updates over the socket.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, DoorOpen, EyeOff, Lock, Plus, ShieldCheck, Users } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { ROLE_LABEL, ROOM_ACCESS, ROOM_ACCESS_LABEL, ROOM_KIND_LABEL, ROOM_KINDS, type RoomAccess, type RoomKind } from '@muster/shared/client';
import { Dialog } from '../../components/overlays';
import { PresenceAvatar, usePresence } from '../../components/presence';
import { Badge, Button, Card, cx, EmptyState, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { teamsQuery } from '../../lib/queries';
import { toast } from '../../lib/realtime';
import { useShell } from './AppShell';

export const roomsQuery = (slug: string, archived = false) => ({
  queryKey: ['org', slug, 'rooms', archived ? 'archived' : 'live'],
  queryFn: () => unwrap(api.o[':slug'].rooms.$get({ param: { slug }, query: archived ? { archived: '1' as const } : {} })),
  staleTime: 30_000,
});

export function AccessIcon({ access, locked }: { access: RoomAccess; locked?: boolean }) {
  if (locked) return <Lock className="size-3.5 text-warning" aria-label="Locked" />;
  if (access === 'private') return <EyeOff className="size-3.5 text-muted" aria-label="Private" />;
  if (access === 'restricted') return <ShieldCheck className="size-3.5 text-muted" aria-label="Restricted" />;
  return null;
}

export default function RoomsPage() {
  const { org } = useShell();
  const slug = org.slug;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const q = useQuery(roomsQuery(slug, archived));
  const presence = usePresence(slug);
  const join = useMutation({
    mutationFn: (id: string) => unwrap(api.o[':slug'].rooms[':id'].join.$post({ param: { slug, id } })),
    onSuccess: (_r, id) => { void qc.invalidateQueries({ queryKey: ['org', slug, 'rooms'] }); navigate(`/o/${slug}/rooms/${id}`); },
  });
  const knock = useMutation({
    mutationFn: (id: string) => unwrap(api.o[':slug'].rooms[':id'].knock.$post({ param: { slug, id } })),
    onSuccess: () => toast('Knocked. A host has 2 minutes to let you in.'),
  });

  const rooms = q.data?.rooms ?? [];
  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Rooms</h1>
          <p className="text-[13px] text-muted mt-1">Where the team gathers. You are in one room at a time; joining another moves you.</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setArchived((a) => !a)}><Archive className="size-4" />{archived ? 'Live rooms' : 'Archived'}</Button>
        {q.data?.canCreate && !archived && <Button size="sm" onClick={() => setCreating(true)}><Plus className="size-4" />New room</Button>}
      </header>

      {(join.isError || knock.isError) && <Notice tone="danger">{errorMessage(join.error ?? knock.error)}</Notice>}

      {q.isPending ? <div className="py-20 grid place-items-center"><Spinner /></div>
        : q.isError ? <Notice tone="danger">{errorMessage(q.error)}</Notice>
        : !rooms.length ? (
          <Card><EmptyState icon={<DoorOpen className="size-5" />} title={archived ? 'No archived rooms' : 'No rooms yet'}>
            {archived ? 'Archived rooms keep their chat and attendance history.' : q.data.canCreate ? 'Create a room for your team, a daily stand-up or a lounge.' : 'A Supervisor can create rooms for your team.'}
          </EmptyState></Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {rooms.map((r) => {
              const full = !!r.maxParticipants && r.participants.length >= r.maxParticipants;
              return (
                <Card key={r.id} className={cx('p-4 flex flex-col gap-3 transition-colors', r.here && 'border-accent/60 bg-accent-soft/30')}>
                  <div className="flex items-start gap-2">
                    <Link to={`/o/${slug}/rooms/${r.id}`} className="min-w-0 flex-1 group">
                      <span className="flex items-center gap-1.5">
                        <span className="font-semibold truncate group-hover:underline">{r.name}</span>
                        <AccessIcon access={r.access} locked={r.isLocked} />
                      </span>
                      <span className="block text-[12px] text-faint truncate">{ROOM_KIND_LABEL[r.kind]}{r.teamName ? ` · ${r.teamName}` : ''}{r.description ? ` · ${r.description}` : ''}</span>
                    </Link>
                    {r.liveMeeting && <Badge tone="danger">Live</Badge>}
                    {r.here && <Badge tone="accent">You’re here</Badge>}
                  </div>
                  <div className="flex items-center gap-1.5 min-h-8 flex-wrap">
                    {r.participants.length ? r.participants.slice(0, 8).map((p) => (
                      <span key={p.id} title={p.name}><PresenceAvatar name={p.name} state={presence.get(p.id)?.state} size={28} /></span>
                    )) : <span className="text-[12.5px] text-faint">Nobody here</span>}
                    {r.participants.length > 8 && <span className="text-[12px] text-muted">+{r.participants.length - 8}</span>}
                  </div>
                  <div className="flex items-center gap-2 mt-auto">
                    <span className="text-[12px] text-muted inline-flex items-center gap-1"><Users className="size-3.5" />{r.participants.length}{r.maxParticipants ? ` / ${r.maxParticipants}` : ''}</span>
                    <span className="flex-1" />
                    {archived ? <Link to={`/o/${slug}/rooms/${r.id}`}><Button size="sm" variant="secondary">View</Button></Link>
                      : r.here ? <Link to={`/o/${slug}/rooms/${r.id}`}><Button size="sm" variant="secondary">Open</Button></Link>
                      : r.canEnter ? <Button size="sm" loading={join.isPending && join.variables === r.id} onClick={() => join.mutate(r.id)}>Join</Button>
                      : <Button size="sm" variant="secondary" loading={knock.isPending && knock.variables === r.id} onClick={() => knock.mutate(r.id)}
                          title={r.isLocked ? 'Locked' : full ? 'Full' : 'Not on the list'}>Knock</Button>}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      {creating && <RoomDialog slug={slug} onClose={() => setCreating(false)} />}
    </div>
  );
}

type RoomForm = { name: string; description: string; kind: RoomKind; access: RoomAccess; minRole: string; teamId: string; maxParticipants: string };

/** Create (no `room`) or edit a room. */
export function RoomDialog({ slug, onClose, room }: {
  slug: string; onClose: () => void;
  room?: { id: string; name: string; description: string | null; kind: RoomKind; access: RoomAccess; minRole: string | null; teamId: string | null; maxParticipants: number | null };
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const teams = useQuery(teamsQuery(slug)).data?.teams ?? [];
  const [f, setF] = useState<RoomForm>({
    name: room?.name ?? '', description: room?.description ?? '', kind: room?.kind ?? 'team', access: room?.access ?? 'open',
    minRole: room?.minRole ?? '', teamId: room?.teamId ?? '', maxParticipants: room?.maxParticipants ? String(room.maxParticipants) : '',
  });
  const body = {
    name: f.name, description: f.description.trim() || null, kind: f.kind, access: f.access,
    minRole: f.access === 'restricted' && f.minRole ? (f.minRole as 'member') : null,
    teamId: f.teamId || null, maxParticipants: f.maxParticipants ? Number(f.maxParticipants) : null,
  };
  const run = useMutation({
    mutationFn: async (): Promise<string> => room
      ? (await unwrap(api.o[':slug'].rooms[':id'].$patch({ param: { slug, id: room.id }, json: body }))).room.id
      : (await unwrap(api.o[':slug'].rooms.$post({ param: { slug }, json: body }))).room.id,
    onSuccess: (id) => { void qc.invalidateQueries({ queryKey: ['org', slug, 'rooms'] }); void qc.invalidateQueries({ queryKey: ['org', slug, 'room', id] }); onClose(); if (!room) navigate(`/o/${slug}/rooms/${id}`); },
  });
  const fe = fieldErrors(run.error);
  const set = (k: keyof RoomForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Dialog open onClose={onClose} title={room ? 'Room settings' : 'New room'} description="Open: anyone can join. Restricted: everyone sees it, only its list (or a role) joins. Private: only its list sees it." width={520}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
        <Field label="Name" htmlFor="rm-name" error={fe.name}><Input id="rm-name" value={f.name} onChange={set('name')} placeholder="Daily stand-up" maxLength={80} /></Field>
        <Field label="Description" htmlFor="rm-desc" error={fe.description}><Input id="rm-desc" value={f.description} onChange={set('description')} placeholder="Optional" maxLength={500} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind" htmlFor="rm-kind"><Select id="rm-kind" value={f.kind} onChange={set('kind')}>{ROOM_KINDS.map((k) => <option key={k} value={k}>{ROOM_KIND_LABEL[k]}</option>)}</Select></Field>
          <Field label="Access" htmlFor="rm-access"><Select id="rm-access" value={f.access} onChange={set('access')}>{ROOM_ACCESS.map((k) => <option key={k} value={k}>{ROOM_ACCESS_LABEL[k]}</option>)}</Select></Field>
          <Field label="Team" htmlFor="rm-team" error={fe.teamId}>
            <Select id="rm-team" value={f.teamId} onChange={set('teamId')}><option value="">No team</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
          </Field>
          <Field label="Capacity" htmlFor="rm-cap" error={fe.maxParticipants}><Input id="rm-cap" type="number" min={2} max={500} value={f.maxParticipants} onChange={set('maxParticipants')} placeholder="No limit" /></Field>
          {f.access === 'restricted' && (
            <Field label="Also open to" htmlFor="rm-role" hint="Anyone with this role or higher can join without being listed.">
              <Select id="rm-role" value={f.minRole} onChange={set('minRole')}>
                <option value="">Only people on the list</option>
                {(['member', 'supervisor', 'admin'] as const).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}s and above</option>)}
              </Select>
            </Field>
          )}
        </div>
        {run.isError && !Object.keys(fe).length && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={run.isPending} disabled={f.name.trim().length < 2}>{room ? 'Save' : 'Create room'}</Button>
        </div>
      </form>
    </Dialog>
  );
}
