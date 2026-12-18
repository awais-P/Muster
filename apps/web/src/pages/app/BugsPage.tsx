// Module 6 — FR-6.7 bug list with filters. Members see bugs on their tasks; Supervisors see their scope; Admins see all.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bug, Search } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { BUG_SEVERITIES, BUG_STATUS_LABEL, BUG_STATUSES, type BugSeverity, type BugStatus } from '@muster/shared/client';
import { BugDialog, BugStatusBadge, SeverityBadge } from '../../components/bugs';
import { Card, EmptyState, Input, Notice, Select, Spinner } from '../../components/ui';
import { api, errorMessage, unwrap } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { membersQuery, orgQuery, projectsQuery } from '../../lib/queries';
import { useShell } from './AppShell';

export default function BugsPage() {
  const { org } = useShell();
  const slug = org.slug;
  const [params, setParams] = useSearchParams();
  const me = useQuery(orgQuery(slug)).data?.membership.id;
  const members = useQuery(membersQuery(slug)).data?.members ?? [];
  const projects = useQuery(projectsQuery(slug)).data?.projects ?? [];
  const names = new Map(members.map((m) => [m.id, m.fullName]));

  const status = params.get('status') ?? 'active';
  const severity = params.get('severity') ?? '';
  const project = params.get('project') ?? '';
  const who = params.get('who') ?? '';
  const [q, setQ] = useState(params.get('q') ?? '');
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  useEffect(() => { const t = setTimeout(() => set('q', q.trim()), 250); return () => clearTimeout(t); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = params.get('bug');

  const assigneeId = who === 'me' ? me : who || undefined;
  const filters = {
    ...(status !== 'all' ? { status: status as BugStatus | 'active' } : {}),
    ...(severity ? { severity: severity as BugSeverity } : {}),
    ...(project ? { projectKey: project } : {}),
    ...(assigneeId ? { assigneeId } : {}),
    ...(params.get('q') ? { q: params.get('q')! } : {}),
  };
  const list = useQuery({
    queryKey: ['org', slug, 'bugs', filters],
    queryFn: () => unwrap(api.o[':slug'].bugs.$get({ param: { slug }, query: filters })),
    placeholderData: (prev) => prev,
    enabled: who !== 'me' || !!me,
  });

  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-8 space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Bugs</h1>
        <p className="text-[13px] text-muted mt-1">Bug reports (BTR) raised during testing, most severe first. Open a bug to fix, verify, reopen or close it.</p>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-48">
          <Search className="size-4 text-faint absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title or BTR-12" aria-label="Search bugs" className="pl-9 h-9" />
        </div>
        <Select aria-label="Status" className="w-auto! h-9 text-[13px]" value={status} onChange={(e) => set('status', e.target.value === 'active' ? '' : e.target.value)}>
          <option value="active">Open (any)</option>
          <option value="all">All statuses</option>
          {BUG_STATUSES.map((s) => <option key={s} value={s}>{BUG_STATUS_LABEL[s]}</option>)}
        </Select>
        <Select aria-label="Severity" className="w-auto! h-9 text-[13px]" value={severity} onChange={(e) => set('severity', e.target.value)}>
          <option value="">Any severity</option>
          {BUG_SEVERITIES.map((s) => <option key={s} value={s} className="capitalize">{s[0]!.toUpperCase() + s.slice(1)}</option>)}
        </Select>
        <Select aria-label="Project" className="w-auto! h-9 text-[13px]" value={project} onChange={(e) => set('project', e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => <option key={p.id} value={p.key}>{p.key} · {p.name}</option>)}
        </Select>
        <Select aria-label="Fixer" className="w-auto! h-9 text-[13px]" value={who} onChange={(e) => set('who', e.target.value)}>
          <option value="">Any fixer</option>
          <option value="me">Assigned to me</option>
          {members.filter((m) => m.status === 'active' && m.id !== me).map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
        </Select>
      </div>

      <Card>
        {list.isPending ? <div className="py-16 grid place-items-center"><Spinner /></div>
          : list.isError ? <div className="p-5"><Notice tone="danger">{errorMessage(list.error)}</Notice></div>
          : !list.data.bugs.length ? <EmptyState icon={<Bug className="size-5" />} title="No bugs here">Nothing matches these filters. Testers report bugs from a task’s panel.</EmptyState>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="text-faint text-[11.5px] uppercase tracking-wider border-b border-border text-left">
                    <th className="font-medium px-5 py-2.5">Bug</th>
                    <th className="font-medium px-3 py-2.5">Task</th>
                    <th className="font-medium px-3 py-2.5">Severity</th>
                    <th className="font-medium px-3 py-2.5">Status</th>
                    <th className="font-medium px-3 py-2.5">Fixer</th>
                    <th className="font-medium px-5 py-2.5 text-right">Raised</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {list.data.bugs.map((b) => (
                    <tr key={b.id} onClick={() => set('bug', b.id)} className="hover:bg-surface-2 cursor-pointer">
                      <td className="px-5 py-2.5 max-w-[260px]">
                        <span className="flex items-center gap-2.5"><span className="font-mono text-[12px] text-muted shrink-0">BTR-{b.number}</span><button type="button" className="truncate font-medium text-left cursor-pointer hover:underline focus-visible:underline outline-none" onClick={(e) => { e.stopPropagation(); set('bug', b.id); }}>{b.title}</button></span>
                      </td>
                      <td className="px-3 py-2.5 max-w-[180px] truncate text-muted"><span className="font-mono text-[12px] mr-1.5">{b.projectKey}-{b.taskNumber}</span>{b.taskTitle}</td>
                      <td className="px-3 py-2.5"><SeverityBadge s={b.severity} /></td>
                      <td className="px-3 py-2.5 whitespace-nowrap"><BugStatusBadge s={b.status} />{b.reopenCount > 0 && <span className="ml-1.5 text-[11.5px] text-warning">↻{b.reopenCount}</span>}</td>
                      <td className="px-3 py-2.5 text-muted whitespace-nowrap">{b.assignedTo ? names.get(b.assignedTo) ?? '—' : 'Unassigned'}</td>
                      <td className="px-5 py-2.5 text-right text-muted whitespace-nowrap">{relativeTime(b.createdAt as unknown as string)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>
      {open && <BugDialog slug={slug} bugId={open} onClose={() => set('bug', '')} showTaskLink />}
    </div>
  );
}
