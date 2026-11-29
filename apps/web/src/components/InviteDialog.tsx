import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Link2, Mail } from 'lucide-react';
import { grantableRoles, INVITE_TTL_DAYS, ROLE_LABEL, type Role } from '@muster/shared/client';
import { api, errorMessage, fieldErrors, unwrap } from '../lib/api';
import { orgQuery, teamsQuery } from '../lib/queries';
import { Dialog } from './overlays';
import { Button, cx, Field, Input, Notice, Select } from './ui';

/** FR-1.4 — invite by email or by shareable link, with the role chosen up front. */
export function InviteDialog({ slug, myRole, open, onClose }: { slug: string; myRole: Role; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const roles = grantableRoles(myRole);
  const [kind, setKind] = useState<'email' | 'link'>('email');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>(roles.includes('member') ? 'member' : roles[0]!);
  const [copied, setCopied] = useState(false);
  // Supervisors invite into teams they lead (required); Admins may pick any team (optional).
  const me = useQuery({ ...orgQuery(slug), enabled: open }).data?.membership.id;
  const allTeams = useQuery({ ...teamsQuery(slug), enabled: open }).data?.teams ?? [];
  const isSupervisor = myRole === 'supervisor';
  const teamChoices = isSupervisor ? allTeams.filter((t) => t.leadId === me) : allTeams;
  const [teamId, setTeamId] = useState('');
  const chosenTeam = teamId || (isSupervisor ? teamChoices[0]?.id ?? '' : '');

  const create = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].invitations.$post({
      param: { slug },
      json: { kind, ...(kind === 'email' ? { email } : {}), role: role as Exclude<Role, 'owner'>, ...(chosenTeam ? { teamId: chosenTeam } : {}) },
    })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['org', slug] });
    },
  });
  const fields = fieldErrors(create.error);

  function close() {
    onClose();
    setTimeout(() => { create.reset(); setEmail(''); setCopied(false); }, 150);
  }
  function submit(e: FormEvent) { e.preventDefault(); create.mutate(); }
  async function copy(link: string) {
    await navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Dialog open={open} onClose={close} title="Invite people" description={`Invitations expire after ${INVITE_TTL_DAYS} days.`}>
      {create.data ? (
        <div className="space-y-4">
          <Notice tone="success">
            {create.data.invitation.kind === 'email'
              ? <>Invitation sent to <b>{create.data.invitation.email}</b>. You can also share this link with them:</>
              : <>Anyone with this link can join as <b>{ROLE_LABEL[create.data.invitation.role]}</b> until it expires.</>}
          </Notice>
          <div className="flex gap-2">
            <Input readOnly value={create.data.link} onFocus={(e) => e.currentTarget.select()} className="font-mono text-[12.5px]" aria-label="Invitation link" />
            <Button variant="secondary" onClick={() => copy(create.data.link)} aria-label="Copy link">
              {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
            </Button>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={() => { create.reset(); setEmail(''); }}>Invite another</Button>
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-surface-1 border border-border" role="tablist">
            {([['email', 'By email', <Mail key="m" className="size-4" />], ['link', 'Invite link', <Link2 key="l" className="size-4" />]] as const).map(([k, label, icon]) => (
              <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
                className={cx('h-8 rounded-md text-[13px] font-medium flex items-center justify-center gap-2 cursor-pointer',
                  kind === k ? 'bg-surface-3 text-text shadow-sm' : 'text-muted hover:text-text')}>
                {icon}{label}
              </button>
            ))}
          </div>
          {create.isError && !Object.keys(fields).length && <Notice tone="danger">{errorMessage(create.error)}</Notice>}
          {kind === 'email' && (
            <Field label="Email address" htmlFor="invite-email" error={fields.email}>
              <Input id="invite-email" type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="colleague@company.com" invalid={!!fields.email} />
            </Field>
          )}
          <Field label="Role" htmlFor="invite-role" error={fields.role}
            hint={role === 'supervisor' ? 'Supervisors assign work and see their team.' : role === 'admin' ? 'Admins manage the whole organization.' : 'Members work on tasks assigned to them.'}>
            <Select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>
          </Field>
          {(teamChoices.length > 0 || isSupervisor) && (
            <Field label="Team" htmlFor="invite-team" hint={isSupervisor ? 'They join one of the teams you lead.' : 'Optional. They join this team when they accept.'}>
              {isSupervisor && teamChoices.length === 0 ? (
                <Notice tone="warning">You do not lead a team yet. Ask an Admin to make you a team lead.</Notice>
              ) : (
                <Select id="invite-team" value={chosenTeam} onChange={(e) => setTeamId(e.target.value)}>
                  {!isSupervisor && <option value="">No team</option>}
                  {teamChoices.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              )}
            </Field>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={isSupervisor && !chosenTeam}>{kind === 'email' ? 'Send invitation' : 'Create link'}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
