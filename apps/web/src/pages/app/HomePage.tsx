import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CheckCircle2, Circle, Clock3, Globe2, Lock, UserPlus, Users, X } from 'lucide-react';
import { Link } from 'react-router';
import { atLeast, ROLE_LABEL } from '@muster/shared/client';
import { InviteDialog } from '../../components/InviteDialog';
import { Badge, Button, Card, CardHeader, Spinner } from '../../components/ui';
import { api, unwrap } from '../../lib/api';
import { WEEKDAYS } from '../../lib/format';
import { orgQuery } from '../../lib/queries';
import { useShell } from './AppShell';

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

export default function HomePage() {
  const { org, session } = useShell();
  const q = useQuery(orgQuery(org.slug));
  const qc = useQueryClient();
  const [inviting, setInviting] = useState(false);
  const canInvite = atLeast(org.role, 'supervisor');
  const isAdmin = atLeast(org.role, 'admin');
  const dismiss = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].checklist.$patch({ param: { slug: org.slug }, json: { dismissed: true } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: orgQuery(org.slug).queryKey }),
  });

  const firstName = session.user.fullName.split(' ')[0];
  const data = q.data;
  const items = data?.checklist.items ?? [];
  const done = items.filter((i) => i.done).length;

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[13px] text-faint">{org.name}</p>
          <h1 className="text-2xl font-semibold tracking-tight mt-0.5">{greeting()}, {firstName}</h1>
        </div>
        {canInvite && <Button onClick={() => setInviting(true)}><UserPlus className="size-4" />Invite people</Button>}
      </header>

      {!data ? (
        <div className="py-16 grid place-items-center"><Spinner /></div>
      ) : (
        <div className="grid lg:grid-cols-[1fr_320px] gap-6 items-start">
          {!canInvite ? (
            <Card className="p-6">
              <p className="font-medium">Welcome to {org.name}</p>
              <p className="text-[13px] text-muted mt-1">
                Tasks your supervisor assigns to you will appear here, with a one-tap timer. Rooms and roll call arrive soon after.
              </p>
            </Card>
          ) : !data.checklist.dismissed ? (
            <Card>
              <CardHeader
                title="Get your team set up"
                description={`${done} of ${items.length} done`}
                action={isAdmin && (
                  <Button variant="ghost" size="sm" onClick={() => dismiss.mutate()} loading={dismiss.isPending} aria-label="Hide checklist"><X className="size-4" /></Button>
                )}
              />
              <div className="px-5"><div className="h-1.5 rounded-full bg-surface-3 overflow-hidden">
                <div className="h-full rounded-full bg-gradient-to-r from-[#7c3aed] to-[#a78bfa] transition-all" style={{ width: `${(done / Math.max(items.length, 1)) * 100}%` }} />
              </div></div>
              <ul className="p-3 mt-2">
                {items.map((item) => (
                  <li key={item.key} className="flex items-center gap-3 px-2 py-2.5 rounded-lg">
                    {item.done ? <CheckCircle2 className="size-5 text-success shrink-0" aria-label="Done" />
                      : item.available ? <Circle className="size-5 text-faint shrink-0" aria-label="To do" />
                      : <Lock className="size-4.5 text-faint shrink-0 mx-[1px]" aria-label="Not available yet" />}
                    <span className={item.done ? 'text-muted line-through decoration-faint' : item.available ? '' : 'text-faint'}>{item.label}</span>
                    <span className="flex-1" />
                    {!item.done && item.available && item.key === 'invite' && canInvite && (
                      <Button size="sm" variant="secondary" onClick={() => setInviting(true)}>Invite</Button>
                    )}
                    {!item.done && item.available && item.key === 'team' && isAdmin && (
                      <Link to={`/o/${org.slug}/teams`}><Button size="sm" variant="secondary">Create team</Button></Link>
                    )}
                    {!item.done && item.available && (item.key === 'project' || item.key === 'assign') && (
                      <Link to={`/o/${org.slug}/projects`}><Button size="sm" variant="secondary">{item.key === 'project' ? 'New project' : 'Open projects'}</Button></Link>
                    )}
                    {!item.available && <Badge>Coming soon</Badge>}
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            <Card className="p-6">
              <p className="font-medium">You are all set.</p>
              <p className="text-[13px] text-muted mt-1">Tasks, timers and rooms arrive in the next updates.</p>
            </Card>
          )}

          <Card>
            <CardHeader title="Your organization" />
            <dl className="px-5 pb-5 space-y-3.5 text-[13.5px]">
              <Row icon={<Users />} label="Members">{data.memberCount}</Row>
              <Row icon={<Globe2 />} label="Time zone">{data.organization.timezone.replace('_', ' ')}</Row>
              <Row icon={<Clock3 />} label="Working hours">{data.organization.workStart} – {data.organization.workEnd}</Row>
              <Row icon={<CalendarClock />} label="Working days">
                {WEEKDAYS.filter((d) => data.organization.workDays.includes(d.n)).map((d) => d.short).join(', ')}
              </Row>
              <Row icon={<CheckCircle2 />} label="Your role"><Badge tone="accent">{ROLE_LABEL[org.role]}</Badge></Row>
            </dl>
          </Card>
        </div>
      )}

      {canInvite && <InviteDialog slug={org.slug} myRole={org.role} open={inviting} onClose={() => setInviting(false)} />}
    </div>
  );
}

function Row({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-faint [&_svg]:size-4">{icon}</span>
      <dt className="text-muted flex-1">{label}</dt>
      <dd className="font-medium text-right">{children}</dd>
    </div>
  );
}
