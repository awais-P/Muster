import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, Mail, Trash2, UserPlus, Users } from 'lucide-react';
import { atLeast, ROLE_LABEL, type Role } from '@muster/shared/client';
import { InviteDialog } from '../../components/InviteDialog';
import { Avatar, Badge, Button, Card, CardHeader, EmptyState, Notice, Spinner } from '../../components/ui';
import { api, errorMessage, unwrap } from '../../lib/api';
import { formatDate, relativeTime } from '../../lib/format';
import { invitationsQuery, membersQuery } from '../../lib/queries';
import { useShell } from './AppShell';

const roleTone = (r: Role) => (r === 'owner' ? 'accent' : r === 'admin' ? 'accent' : r === 'supervisor' ? 'success' : 'neutral') as 'accent' | 'success' | 'neutral';

export default function MembersPage() {
  const { org, session } = useShell();
  const canInvite = atLeast(org.role, 'supervisor');
  const members = useQuery(membersQuery(org.slug));
  const invites = useQuery({ ...invitationsQuery(org.slug), enabled: canInvite });
  const [inviting, setInviting] = useState(false);
  const qc = useQueryClient();
  const revoke = useMutation({
    mutationFn: (id: string) => unwrap(api.o[':slug'].invitations[':id'].$delete({ param: { slug: org.slug, id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['org', org.slug] }),
  });

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Members</h1>
          <p className="text-[13px] text-muted mt-1">Everyone in {org.name}. Teams and reporting lines arrive with the next update.</p>
        </div>
        {canInvite && <Button onClick={() => setInviting(true)}><UserPlus className="size-4" />Invite people</Button>}
      </header>

      <Card>
        <CardHeader title="People" description={members.data ? `${members.data.members.length} total` : undefined} />
        {members.isPending ? <div className="py-10 grid place-items-center"><Spinner /></div>
          : members.isError ? <div className="p-5"><Notice tone="danger">{errorMessage(members.error)}</Notice></div>
          : (
            <ul className="divide-y divide-border border-t border-border">
              {members.data.members.map((m) => (
                <li key={m.id} className="flex items-center gap-3.5 px-5 py-3">
                  <Avatar name={m.fullName} size={34} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium truncate">{m.fullName}{m.userId === session.user.id && <span className="text-faint font-normal"> (you)</span>}</p>
                    <p className="text-[12.5px] text-muted truncate">{m.email}</p>
                  </div>
                  <span className="hidden sm:block text-[12.5px] text-faint">Joined {formatDate(m.joinedAt)}</span>
                  <Badge tone={roleTone(m.role)}>{ROLE_LABEL[m.role]}</Badge>
                  {m.status !== 'active' && <Badge tone="warning">{m.status}</Badge>}
                </li>
              ))}
            </ul>
          )}
      </Card>

      {canInvite && (
        <Card>
          <CardHeader title="Pending invitations" description={atLeast(org.role, 'admin') ? 'All open invitations' : 'Invitations you sent'} />
          {revoke.isError && <div className="px-5 pb-3"><Notice tone="danger">{errorMessage(revoke.error)}</Notice></div>}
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

      {canInvite && <InviteDialog slug={org.slug} myRole={org.role} open={inviting} onClose={() => setInviting(false)} />}
    </div>
  );
}
