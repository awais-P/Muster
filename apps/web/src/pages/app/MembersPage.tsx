import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, Mail, MoreHorizontal, Trash2, UserPlus, Users } from 'lucide-react';
import { atLeast, ROLE_LABEL, type Role } from '@muster/shared/client';
import { InviteDialog } from '../../components/InviteDialog';
import { PresenceAvatar, PresenceLabel, usePresence } from '../../components/presence';
import { Dialog, Menu, MenuItem } from '../../components/overlays';
import { Avatar, Badge, Button, Card, CardHeader, cx, EmptyState, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { api, errorMessage, unwrap } from '../../lib/api';
import { formatDate, relativeTime } from '../../lib/format';
import { invitationsQuery, membersQuery, teamsQuery, type Member } from '../../lib/queries';
import { useShell } from './AppShell';

const roleTone = (r: Role) => (r === 'owner' || r === 'admin' ? 'accent' : r === 'supervisor' ? 'success' : 'neutral') as 'accent' | 'success' | 'neutral';
type Action = { kind: 'manager' | 'title' | 'remove' | 'transfer'; member: Member };

export default function MembersPage() {
  const { org, session } = useShell();
  const canInvite = atLeast(org.role, 'supervisor');
  const members = useQuery(membersQuery(org.slug));
  const presence = usePresence(org.slug);
  const teams = useQuery(teamsQuery(org.slug));
  const invites = useQuery({ ...invitationsQuery(org.slug), enabled: canInvite });
  const [tab, setTab] = useState<'people' | 'chart'>('people');
  const [inviting, setInviting] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['org', org.slug] });

  const update = useMutation({
    mutationFn: ({ id, json }: { id: string; json: { role?: Exclude<Role, 'owner'>; reportsToId?: string | null; jobTitle?: string | null } }) =>
      unwrap(api.o[':slug'].members[':id'].$patch({ param: { slug: org.slug, id }, json })),
    onSuccess: () => { void refresh(); setAction(null); },
  });
  const status = useMutation({
    mutationFn: ({ id, to }: { id: string; to: 'suspend' | 'restore' | 'remove' }) => {
      const param = { slug: org.slug, id };
      return to === 'remove' ? unwrap(api.o[':slug'].members[':id'].$delete({ param }))
        : to === 'suspend' ? unwrap(api.o[':slug'].members[':id'].suspend.$post({ param }))
        : unwrap(api.o[':slug'].members[':id'].restore.$post({ param }));
    },
    onSuccess: () => { void refresh(); setAction(null); },
  });
  const transfer = useMutation({
    mutationFn: (membershipId: string) => unwrap(api.o[':slug'].members['transfer-ownership'].$post({ param: { slug: org.slug }, json: { membershipId } })),
    onSuccess: () => { void qc.invalidateQueries(); setAction(null); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => unwrap(api.o[':slug'].invitations[':id'].$delete({ param: { slug: org.slug, id } })),
    onSuccess: () => void refresh(),
  });

  const list = members.data?.members ?? [];
  const byId = new Map(list.map((m) => [m.id, m]));
  const teamName = new Map((teams.data?.teams ?? []).map((t) => [t.id, t.name]));
  const pageError = update.error ?? status.error ?? transfer.error ?? revoke.error;

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Members</h1>
          <p className="text-[13px] text-muted mt-1">Everyone in {org.name}, their roles and who they report to.</p>
        </div>
        {canInvite && <Button onClick={() => setInviting(true)}><UserPlus className="size-4" />Invite people</Button>}
      </header>

      <div className="inline-grid grid-cols-2 gap-1 p-1 rounded-lg bg-surface-1 border border-border" role="tablist">
        {(['people', 'chart'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={cx('h-8 px-4 rounded-md text-[13px] font-medium cursor-pointer', tab === t ? 'bg-surface-3 text-text' : 'text-muted hover:text-text')}>
            {t === 'people' ? 'People' : 'Org chart'}
          </button>
        ))}
      </div>

      {pageError && !action && <Notice tone="danger">{errorMessage(pageError)}</Notice>}

      {members.isPending ? <div className="py-10 grid place-items-center"><Spinner /></div>
        : members.isError ? <Notice tone="danger">{errorMessage(members.error)}</Notice>
        : tab === 'chart' ? <OrgChart members={list} />
        : (
          <Card>
            <CardHeader title="People" description={`${list.filter((m) => m.status === 'active').length} active`} />
            <ul className="divide-y divide-border border-t border-border">
              {list.map((m) => {
                const manager = m.reportsToId ? byId.get(m.reportsToId) : undefined;
                return (
                  <li key={m.id} className={cx('flex items-center gap-3.5 px-5 py-3', m.status !== 'active' && 'opacity-60')}>
                    <PresenceAvatar name={m.fullName} state={m.status === 'active' ? presence.get(m.id)?.state : undefined} size={34} />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate">
                        {m.fullName}{m.userId === session.user.id && <span className="text-faint font-normal"> (you)</span>}
                        {m.jobTitle && <span className="text-muted font-normal"> · {m.jobTitle}</span>}
                      </p>
                      <p className="text-[12.5px] text-muted truncate">
                        {m.email}{manager && <> · reports to {manager.fullName}</>}
                      </p>
                      {m.status === 'active' && <PresenceLabel p={presence.get(m.id)} />}
                      {m.teamIds.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">{m.teamIds.map((t) => <Badge key={t} className="h-5 text-[11px]">{teamName.get(t) ?? 'Team'}</Badge>)}</div>
                      )}
                    </div>
                    <span className="hidden md:block text-[12.5px] text-faint">Joined {formatDate(m.joinedAt)}</span>
                    {m.status !== 'active' && <Badge tone="warning">{m.status === 'left' ? 'Removed' : 'Suspended'}</Badge>}
                    <Badge tone={roleTone(m.role)}>{ROLE_LABEL[m.role]}</Badge>
                    {m.manageable ? (
                      <MemberMenu member={m} actorRole={org.role}
                        onRole={(role) => update.mutate({ id: m.id, json: { role } })}
                        onStatus={(to) => to === 'remove' ? setAction({ kind: 'remove', member: m }) : status.mutate({ id: m.id, to })}
                        onAction={(kind) => setAction({ kind, member: m })} />
                    ) : <span className="w-8" />}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}

      {canInvite && tab === 'people' && (
        <Card>
          <CardHeader title="Pending invitations" description={atLeast(org.role, 'admin') ? 'All open invitations' : 'Invitations you sent'} />
          {invites.isPending ? <div className="py-10 grid place-items-center"><Spinner /></div>
            : !invites.data?.invitations.length ? (
              <div className="border-t border-border"><EmptyState icon={<Users className="size-5" />} title="No pending invitations">Invite your team by email or share a link.</EmptyState></div>
            ) : (
              <ul className="divide-y divide-border border-t border-border">
                {invites.data.invitations.map((i) => (
                  <li key={i.id} className="flex items-center gap-3.5 px-5 py-3">
                    <span className="size-[34px] rounded-full bg-surface-3 border border-border-strong grid place-items-center text-muted shrink-0">
                      {i.kind === 'email' ? <Mail className="size-4" /> : <Link2 className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate">{i.kind === 'email' ? i.email : `Invite link${i.useCount ? ` · used ${i.useCount}×` : ''}`}</p>
                      <p className="text-[12.5px] text-muted truncate">By {i.invitedByName} · expires {relativeTime(i.expiresAt)}</p>
                    </div>
                    <Badge tone={roleTone(i.role)}>{ROLE_LABEL[i.role]}</Badge>
                    <Button variant="ghost" size="sm" aria-label="Revoke invitation" loading={revoke.isPending && revoke.variables === i.id} onClick={() => revoke.mutate(i.id)}>
                      <Trash2 className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
        </Card>
      )}

      {action && (
        <ActionDialog action={action} members={list}
          busy={update.isPending || status.isPending || transfer.isPending}
          error={update.error ?? status.error ?? transfer.error}
          onClose={() => { setAction(null); update.reset(); status.reset(); transfer.reset(); }}
          onManager={(reportsToId) => update.mutate({ id: action.member.id, json: { reportsToId } })}
          onTitle={(jobTitle) => update.mutate({ id: action.member.id, json: { jobTitle } })}
          onRemove={() => status.mutate({ id: action.member.id, to: 'remove' })}
          onTransfer={() => transfer.mutate(action.member.id)} />
      )}
      {canInvite && <InviteDialog slug={org.slug} myRole={org.role} open={inviting} onClose={() => setInviting(false)} />}
    </div>
  );
}

function MemberMenu({ member, actorRole, onRole, onStatus, onAction }: {
  member: Member; actorRole: Role;
  onRole: (r: Exclude<Role, 'owner'>) => void; onStatus: (to: 'suspend' | 'restore' | 'remove') => void; onAction: (k: Action['kind']) => void;
}) {
  const roles = (actorRole === 'owner' ? ['admin', 'supervisor', 'member'] : ['supervisor', 'member']) as Exclude<Role, 'owner'>[];
  return (
    <Menu align="right" trigger={({ toggle, open, id }) => (
      <Button variant="ghost" size="sm" onClick={toggle} aria-expanded={open} aria-controls={id} aria-label={`Manage ${member.fullName}`}>
        <MoreHorizontal className="size-4" />
      </Button>
    )}>
      {(close) => (
        <>
          {member.status === 'active' && (
            <>
              <p className="px-2.5 pt-1 pb-1 text-[11px] uppercase tracking-wider text-faint">Role</p>
              {roles.filter((r) => r !== member.role).map((r) => (
                <MenuItem key={r} onSelect={() => { close(); onRole(r); }}>Make {ROLE_LABEL[r]}</MenuItem>
              ))}
              <div className="h-px bg-border my-1.5" />
              <MenuItem onSelect={() => { close(); onAction('manager'); }}>Set manager…</MenuItem>
              <MenuItem onSelect={() => { close(); onAction('title'); }}>Edit job title…</MenuItem>
              {actorRole === 'owner' && member.role === 'admin' && <MenuItem onSelect={() => { close(); onAction('transfer'); }}>Transfer ownership…</MenuItem>}
              <div className="h-px bg-border my-1.5" />
              <MenuItem onSelect={() => { close(); onStatus('suspend'); }}>Suspend</MenuItem>
            </>
          )}
          {member.status !== 'active' && <MenuItem onSelect={() => { close(); onStatus('restore'); }}>Restore access</MenuItem>}
          {member.status !== 'left' && <MenuItem danger onSelect={() => { close(); onStatus('remove'); }}>Remove from organization…</MenuItem>}
        </>
      )}
    </Menu>
  );
}

function ActionDialog({ action, members, busy, error, onClose, onManager, onTitle, onRemove, onTransfer }: {
  action: Action; members: Member[]; busy: boolean; error: unknown; onClose: () => void;
  onManager: (id: string | null) => void; onTitle: (t: string | null) => void; onRemove: () => void; onTransfer: () => void;
}) {
  const m = action.member;
  const [manager, setManager] = useState(m.reportsToId ?? '');
  const [title, setTitle] = useState(m.jobTitle ?? '');
  const managers = members.filter((x) => x.id !== m.id && x.status === 'active' && x.role !== 'member');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (action.kind === 'manager') onManager(manager || null);
    else if (action.kind === 'title') onTitle(title.trim() || null);
  };
  const titles = { manager: `Manager for ${m.fullName}`, title: `Job title for ${m.fullName}`, remove: `Remove ${m.fullName}?`, transfer: 'Transfer ownership?' };
  return (
    <Dialog open onClose={onClose} title={titles[action.kind]}>
      <form onSubmit={submit} className="space-y-4">
        {!!error && <Notice tone="danger">{errorMessage(error)}</Notice>}
        {action.kind === 'manager' && (
          <Field label="Reports to" htmlFor="manager" hint="Their manager can see and manage their work.">
            <Select id="manager" value={manager} onChange={(e) => setManager(e.target.value)}>
              <option value="">No manager</option>
              {managers.map((x) => <option key={x.id} value={x.id}>{x.fullName} — {ROLE_LABEL[x.role]}</option>)}
            </Select>
          </Field>
        )}
        {action.kind === 'title' && (
          <Field label="Job title" htmlFor="title" hint="Optional, e.g. QA Engineer">
            <Input id="title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
          </Field>
        )}
        {action.kind === 'remove' && (
          <p className="text-[13.5px] text-muted">
            They lose access immediately. Their history is kept, and anyone who reports to them is left without a manager until you assign a new one.
          </p>
        )}
        {action.kind === 'transfer' && (
          <p className="text-[13.5px] text-muted">
            <b className="text-text">{m.fullName}</b> becomes the Owner and you become an Admin. Only the new Owner can undo this.
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          {action.kind === 'remove' ? <Button type="button" variant="danger" loading={busy} onClick={onRemove}>Remove</Button>
            : action.kind === 'transfer' ? <Button type="button" loading={busy} onClick={onTransfer}>Transfer ownership</Button>
            : <Button type="submit" loading={busy}>Save</Button>}
        </div>
      </form>
    </Dialog>
  );
}

/** FR-2.6 — reporting lines as an indented tree (active members only). */
function OrgChart({ members }: { members: Member[] }) {
  const active = members.filter((m) => m.status === 'active');
  const ids = new Set(active.map((m) => m.id));
  const children = new Map<string, Member[]>();
  const roots: Member[] = [];
  for (const m of active) {
    if (m.reportsToId && ids.has(m.reportsToId)) children.set(m.reportsToId, [...(children.get(m.reportsToId) ?? []), m]);
    else roots.push(m);
  }
  const Node = ({ m, depth }: { m: Member; depth: number }) => (
    <li>
      <div className="flex items-center gap-3 py-1.5">
        <Avatar name={m.fullName} size={30} />
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium truncate">{m.fullName}</p>
          <p className="text-[12px] text-muted truncate">{m.jobTitle || ROLE_LABEL[m.role]}</p>
        </div>
        {(children.get(m.id)?.length ?? 0) > 0 && <Badge className="h-5 text-[11px] ml-1">{children.get(m.id)!.length}</Badge>}
      </div>
      {children.has(m.id) && depth < 12 && (
        <ul className="ml-[14px] pl-5 border-l border-border-strong">
          {children.get(m.id)!.map((c) => <Node key={c.id} m={c} depth={depth + 1} />)}
        </ul>
      )}
    </li>
  );
  return (
    <Card className="p-5">
      <p className="text-[12.5px] text-muted mb-3">People without a manager appear at the top level. Admins set managers from the People tab.</p>
      <ul className="space-y-1">{roots.map((m) => <Node key={m.id} m={m} depth={0} />)}</ul>
    </Card>
  );
}
