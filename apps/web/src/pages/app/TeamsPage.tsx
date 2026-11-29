import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Crown, Plus, Trash2, UsersRound, X } from 'lucide-react';
import { atLeast } from '@muster/shared/client';
import { Dialog } from '../../components/overlays';
import { Avatar, Button, Card, EmptyState, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { membersQuery, orgQuery, teamsQuery, type Member, type TeamInfo } from '../../lib/queries';
import { useShell } from './AppShell';

/** FR-2.3 — teams with a lead; Admins manage all, a Supervisor manages the teams they lead. */
export default function TeamsPage() {
  const { org } = useShell();
  const teams = useQuery(teamsQuery(org.slug));
  const members = useQuery(membersQuery(org.slug));
  const me = useQuery(orgQuery(org.slug)).data?.membership.id;
  const isAdmin = atLeast(org.role, 'admin');
  const [editing, setEditing] = useState<TeamInfo | 'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const byId = new Map((members.data?.members ?? []).map((m) => [m.id, m]));
  const open = teams.data?.teams.find((t) => t.id === openId) ?? null;

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Teams</h1>
          <p className="text-[13px] text-muted mt-1">Group people by the work they do. A team’s lead supervises its members.</p>
        </div>
        {isAdmin && <Button onClick={() => setEditing('new')}><Plus className="size-4" />New team</Button>}
      </header>

      {teams.isPending ? <div className="py-16 grid place-items-center"><Spinner /></div>
        : teams.isError ? <Notice tone="danger">{errorMessage(teams.error)}</Notice>
        : teams.data.teams.length === 0 ? (
          <Card><EmptyState icon={<UsersRound className="size-5" />} title="No teams yet">
            {isAdmin ? 'Create a team, choose its lead and add people.' : 'An Admin has not created any teams yet.'}
          </EmptyState></Card>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {teams.data.teams.map((t) => {
              const lead = t.leadId ? byId.get(t.leadId) : undefined;
              return (
                <button key={t.id} onClick={() => setOpenId(t.id)}
                  className="text-left rounded-[var(--radius-card)] bg-surface-1 border border-border p-5 hover:border-accent/50 hover:bg-surface-2 transition-colors cursor-pointer">
                  <p className="font-semibold text-[15px] truncate">{t.name}</p>
                  <p className="text-[12.5px] text-muted mt-1 line-clamp-2 min-h-[2lh]">{t.description || 'No description'}</p>
                  <div className="flex items-center justify-between mt-4">
                    <div className="flex -space-x-2">
                      {t.members.slice(0, 5).map((m) => <span key={m.membershipId} className="rounded-full ring-2 ring-surface-1"><Avatar name={m.fullName} size={26} /></span>)}
                      {t.members.length > 5 && <span className="size-[26px] rounded-full bg-surface-3 ring-2 ring-surface-1 grid place-items-center text-[10.5px] text-muted">+{t.members.length - 5}</span>}
                    </div>
                    <span className="text-[12px] text-faint">{t.members.length} {t.members.length === 1 ? 'member' : 'members'}</span>
                  </div>
                  <p className="text-[12px] text-muted mt-3 flex items-center gap-1.5"><Crown className="size-3.5 text-warning" />{lead ? lead.fullName : 'No lead'}</p>
                </button>
              );
            })}
          </div>
        )}

      {editing && <TeamEditor slug={org.slug} team={editing === 'new' ? null : editing} members={members.data?.members ?? []} onClose={() => setEditing(null)} />}
      {open && !editing && (
        <TeamDetail slug={org.slug} team={open} members={members.data?.members ?? []}
          canManage={isAdmin || open.leadId === me} isAdmin={isAdmin}
          onEdit={() => setEditing(open)} onClose={() => setOpenId(null)} />
      )}
    </div>
  );
}

const leaders = (members: Member[]) => members.filter((m) => m.status === 'active' && m.role !== 'member');

function TeamEditor({ slug, team, members, onClose }: { slug: string; team: TeamInfo | null; members: Member[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(team?.name ?? '');
  const [description, setDescription] = useState(team?.description ?? '');
  const [leadId, setLeadId] = useState(team?.leadId ?? '');
  const save = useMutation({
    mutationFn: () => {
      const json = { name, description: description || null, leadId: leadId || null };
      return team
        ? unwrap(api.o[':slug'].teams[':id'].$patch({ param: { slug, id: team.id }, json }))
        : unwrap(api.o[':slug'].teams.$post({ param: { slug }, json }));
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['org', slug] }); onClose(); },
  });
  const fields = fieldErrors(save.error);
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  return (
    <Dialog open onClose={onClose} title={team ? 'Edit team' : 'New team'}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {save.isError && !Object.keys(fields).length && <Notice tone="danger">{errorMessage(save.error)}</Notice>}
        <Field label="Name" htmlFor="team-name" error={fields.name}>
          <Input id="team-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="ERP Team" invalid={!!fields.name} />
        </Field>
        <Field label="Description" htmlFor="team-desc" hint="Optional">
          <Input id="team-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this team works on" />
        </Field>
        <Field label="Team lead" htmlFor="team-lead" error={fields.leadId} hint="Supervisors and above. The lead manages this team’s members.">
          <Select id="team-lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
            <option value="">No lead yet</option>
            {leaders(members).map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
          </Select>
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{team ? 'Save' : 'Create team'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function TeamDetail({ slug, team, members, canManage, isAdmin, onEdit, onClose }: {
  slug: string; team: TeamInfo; members: Member[]; canManage: boolean; isAdmin: boolean; onEdit: () => void; onClose: () => void;
}) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const done = () => qc.invalidateQueries({ queryKey: ['org', slug] });
  const add = useMutation({
    mutationFn: (membershipId: string) => unwrap(api.o[':slug'].teams[':id'].members.$post({ param: { slug, id: team.id }, json: { membershipId } })),
    onSuccess: () => { setAdding(''); void done(); },
  });
  const remove = useMutation({
    mutationFn: (membershipId: string) => unwrap(api.o[':slug'].teams[':id'].members[':membershipId'].$delete({ param: { slug, id: team.id, membershipId } })),
    onSuccess: () => void done(),
  });
  const del = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].teams[':id'].$delete({ param: { slug, id: team.id } })),
    onSuccess: () => { void done(); onClose(); },
  });
  const inTeam = new Set(team.members.map((m) => m.membershipId));
  const candidates = members.filter((m) => m.status === 'active' && !inTeam.has(m.id));
  const error = add.error ?? remove.error ?? del.error;

  return (
    <Dialog open onClose={onClose} title={team.name} description={team.description || undefined} width={520}>
      <div className="space-y-4">
        {error && <Notice tone="danger">{errorMessage(error)}</Notice>}
        <ul className="rounded-xl border border-border divide-y divide-border max-h-72 overflow-y-auto">
          {team.members.length === 0 && <li className="px-4 py-3 text-[13px] text-muted">No members yet.</li>}
          {team.members.map((m) => (
            <li key={m.membershipId} className="flex items-center gap-3 px-4 py-2.5">
              <Avatar name={m.fullName} size={28} />
              <span className="flex-1 truncate">{m.fullName}</span>
              {m.membershipId === team.leadId ? <span className="text-[12px] text-warning inline-flex items-center gap-1"><Crown className="size-3.5" />Lead</span>
                : canManage && (
                  <Button variant="ghost" size="sm" aria-label={`Remove ${m.fullName}`} loading={remove.isPending && remove.variables === m.membershipId} onClick={() => remove.mutate(m.membershipId)}>
                    <X className="size-4" />
                  </Button>
                )}
            </li>
          ))}
        </ul>
        {canManage && candidates.length > 0 && (
          <div className="flex gap-2">
            <Select aria-label="Add a member" value={adding} onChange={(e) => setAdding(e.target.value)}>
              <option value="">Add someone…</option>
              {candidates.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
            </Select>
            <Button variant="secondary" disabled={!adding} loading={add.isPending} onClick={() => add.mutate(adding)}>Add</Button>
          </div>
        )}
        {isAdmin && (
          <div className="flex items-center justify-between pt-2 border-t border-border">
            {confirmDelete ? (
              <span className="flex items-center gap-2 text-[13px]">
                Delete this team?
                <Button variant="danger" size="sm" loading={del.isPending} onClick={() => del.mutate()}>Delete</Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </span>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}><Trash2 className="size-4" />Delete team</Button>
            )}
            <Button variant="secondary" size="sm" onClick={onEdit}>Edit team</Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
