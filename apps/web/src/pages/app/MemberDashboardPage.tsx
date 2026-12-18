// Module 7 — FR-7.2 member page: open work by stage, this week's time, bugs from their work, send-backs.
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Undo2 } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { ROLE_LABEL } from '@muster/shared/client';
import { BugStatusBadge, SeverityBadge } from '../../components/bugs';
import { hm } from '../../components/timer';
import { Avatar, Badge, Card, CardHeader, EmptyState, Notice, Spinner } from '../../components/ui';
import { DueDate, PriorityBadge, StageChip } from '../../components/work';
import { api, errorMessage, unwrap } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { useShell } from './AppShell';
import NotFoundInline from './NotFoundInline';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function MemberDashboardPage() {
  const { org } = useShell();
  const slug = org.slug;
  const { id = '' } = useParams();
  const q = useQuery({
    queryKey: ['org', slug, 'dashboard', 'member', id],
    queryFn: () => unwrap(api.o[':slug'].dashboard.members[':id'].$get({ param: { slug, id } })),
    refetchInterval: 30_000,
  });

  if (q.isPending) return <div className="py-24 grid place-items-center"><Spinner /></div>;
  if (q.isError) return (q.error as { status?: number }).status === 404 ? <NotFoundInline what="Member" back={`/o/${slug}/dashboard`} /> : <div className="p-8"><Notice tone="danger">{errorMessage(q.error)}</Notice></div>;
  const d = q.data;
  const max = Math.max(3600, ...d.week.days);
  const today = (new Date().getDay() + 6) % 7;

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <Link to={`/o/${slug}/dashboard`} className="inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-text"><ArrowLeft className="size-4" />Dashboard</Link>
      <header className="flex flex-wrap items-center gap-4">
        <Avatar name={d.member.name} size={52} />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight truncate">{d.member.name}</h1>
          <p className="text-[13px] text-muted">{d.member.jobTitle ?? ROLE_LABEL[d.member.role]} · {d.member.email}</p>
        </div>
        {d.running ? (
          <Link to={`/o/${slug}/p/${d.running.projectKey}?task=${d.running.taskId}`} className="rounded-lg border border-success/30 bg-success-soft px-3.5 py-2 text-[13px] hover:underline">
            <span className="text-success font-medium">Working now</span> · {d.running.projectKey}-{d.running.number} {d.running.title}
          </Link>
        ) : <Badge>Not working right now</Badge>}
      </header>

      <div className="grid gap-6 md:grid-cols-[1fr_280px]">
        <Card>
          <CardHeader title="This week" description={`${hm(d.week.total)} tracked`} />
          <div className="px-5 pb-5 grid grid-cols-7 gap-2">
            {d.week.days.map((s, i) => (
              <div key={i} className="text-center">
                <div className="h-24 rounded-md bg-surface-2 border border-border flex items-end overflow-hidden" title={hm(s)}>
                  <div className="w-full bg-accent/70 rounded-t-sm" style={{ height: `${(s / max) * 100}%` }} />
                </div>
                <p className={`mt-1.5 text-[11.5px] ${i === today ? 'text-accent-text font-medium' : 'text-faint'}`}>{DAYS[i]}</p>
                <p className="text-[12px] tabular-nums">{s ? hm(s) : '—'}</p>
              </div>
            ))}
          </div>
        </Card>
        <Card className="p-5 space-y-4">
          <Stat label="Open assignments" value={d.assignments.length} />
          <Stat label="Bugs from their work" value={d.bugSummary.confirmed} hint={d.bugSummary.pending ? `+${d.bugSummary.pending} awaiting confirmation` : 'confirmed only'} />
          <Stat label="Send-backs (30 days)" value={d.sendBacks.length} />
          <div>
            <p className="text-[11.5px] uppercase tracking-wider text-faint">Attendance this week</p>
            <p className="text-[13px] mt-0.5">
              <span className="font-semibold tabular-nums">{d.attendance.totals.present}</span> present
              {d.attendance.totals.late > 0 && <span className="text-warning"> · {d.attendance.totals.late} late</span>}
              {d.attendance.totals.absent > 0 && <span className="text-danger"> · {d.attendance.totals.absent} absent</span>}
            </p>
            <div className="flex gap-1 mt-1.5" aria-label="This week, Monday to Sunday">
              {d.attendance.days.map((x) => (
                <span key={x.date} title={`${x.date}: ${x.status}${x.clockInAt ? `, in ${new Date(x.clockInAt as unknown as string).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : ''}`}
                  className={`flex-1 h-1.5 rounded-full ${x.status === 'present' ? 'bg-success' : x.status === 'late' ? 'bg-warning' : x.status === 'absent' ? 'bg-danger' : x.status === 'holiday' ? 'bg-accent' : 'bg-surface-3'}`} />
              ))}
            </div>
            <Link to={`/o/${slug}/attendance?who=m:${d.member.id}`} className="text-[12px] text-accent-text hover:underline">Full report</Link>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Open work" description="Assignments in each task’s current stage." />
        {!d.assignments.length ? <EmptyState icon={<Undo2 className="size-5" />} title="Nothing assigned right now" /> : (
          <ul className="divide-y divide-border">
            {d.assignments.map((a) => (
              <li key={a.assignmentId}>
                <Link to={`/o/${slug}/p/${a.projectKey}?task=${a.taskId}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-2 text-[13px]">
                  <PriorityBadge p={a.priority} compact />
                  <span className="font-mono text-[12px] text-muted w-16 shrink-0">{a.projectKey}-{a.number}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{a.title}</span>
                  <StageChip name={a.stageName} color={a.stageColor} />
                  {a.status === 'in_progress' && <Badge tone="accent">Started</Badge>}
                  <span className="w-14 text-right tabular-nums text-muted">{hm(a.trackedSeconds)}</span>
                  <span className="w-24 text-right"><DueDate at={a.dueAt as unknown as string | null} /></span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader title="Bugs" description="Bugs attributed to their work, and open bugs they are fixing." />
          {!d.bugs.length ? <p className="px-5 pb-5 text-[13px] text-faint">No bugs.</p> : (
            <ul className="divide-y divide-border">
              {d.bugs.map((b) => (
                <li key={b.id}>
                  <Link to={`/o/${slug}/bugs?bug=${b.id}&status=all`} className="flex items-center gap-2.5 px-5 py-2.5 text-[13px] hover:bg-surface-2">
                    <span className="font-mono text-[12px] text-muted shrink-0">BTR-{b.number}</span>
                    <span className="min-w-0 flex-1 truncate">{b.title}</span>
                    <SeverityBadge s={b.severity} />
                    <BugStatusBadge s={b.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Send-backs" description="Their work returned to them in the last 30 days." />
          {!d.sendBacks.length ? <p className="px-5 pb-5 text-[13px] text-faint">None. 🎉</p> : (
            <ul className="divide-y divide-border">
              {d.sendBacks.map((s) => (
                <li key={s.id}>
                  <Link to={`/o/${slug}/p/${s.projectKey}?task=${s.taskId}`} className="block px-5 py-2.5 text-[13px] hover:bg-surface-2">
                    <span className="flex items-center gap-2"><span className="font-mono text-[12px] text-muted">{s.projectKey}-{s.number}</span><span className="truncate flex-1">{s.title}</span><span className="text-[11.5px] text-faint shrink-0">{relativeTime(s.createdAt as unknown as string)}</span></span>
                    <span className="block text-[12.5px] text-muted mt-0.5 truncate">“{s.reason}”{s.actorName ? ` — ${s.actorName}` : ''}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div>
      <p className="text-[11.5px] uppercase tracking-wider text-faint">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-[11.5px] text-muted">{hint}</p>}
    </div>
  );
}
