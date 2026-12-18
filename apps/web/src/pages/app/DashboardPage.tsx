// Module 7 (v1) — the screen Supervisors open first: who is working on what, what needs attention, where work is waiting.
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlarmClock, ArrowDown, ArrowUp, CalendarX2, Clock3, Download, Hourglass, Search } from 'lucide-react';
import { Link } from 'react-router';
import { PRESENCE_LABEL, ROLE_LABEL } from '@muster/shared/client';
import { timeOf } from '../../components/attendance';
import { PresenceAvatar } from '../../components/presence';
import { BugCount } from '../../components/bugs';
import { hm } from '../../components/timer';
import { Card, CardHeader, cx, EmptyState, Input, Notice, Select, Spinner } from '../../components/ui';
import { StageChip } from '../../components/work';
import { csvCell } from '../../lib/tz';
import { api, errorMessage, unwrap } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { teamsQuery } from '../../lib/queries';
import { useShell } from './AppShell';

const fetchBoard = (slug: string) => unwrap(api.o[':slug'].dashboard.board.$get({ param: { slug } }));
const fetchOverview = (slug: string) => unwrap(api.o[':slug'].dashboard.overview.$get({ param: { slug } }));
type Row = Awaited<ReturnType<typeof fetchBoard>>['members'][number] & { today: number; elapsed: number | null };
type SortKey = 'name' | 'working' | 'today' | 'openAssignments' | 'openBugs';
const SORT_KEY = 'muster.board.sort';

/** Re-renders every 30 s so running times stay current without a per-second redraw of the whole board. */
function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

export default function DashboardPage() {
  const { org } = useShell();
  const slug = org.slug;
  const board = useQuery({ queryKey: ['org', slug, 'dashboard', 'board'], queryFn: async () => ({ ...(await fetchBoard(slug)), receivedAt: Date.now() }), refetchInterval: 15_000, refetchOnWindowFocus: true });
  const overview = useQuery({ queryKey: ['org', slug, 'dashboard', 'overview'], queryFn: () => fetchOverview(slug), refetchInterval: 60_000 });
  const teams = useQuery(teamsQuery(slug)).data?.teams ?? [];
  const now = useNow(30_000);

  const [q, setQ] = useState('');
  const [team, setTeam] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>(() => {
    try { return JSON.parse(localStorage.getItem(SORT_KEY) ?? '') as { key: SortKey; dir: 1 | -1 }; } catch { return { key: 'working', dir: -1 }; }
  });
  useEffect(() => { try { localStorage.setItem(SORT_KEY, JSON.stringify(sort)); } catch { /* private mode */ } }, [sort]);

  const rows = useMemo<Row[]>(() => {
    const b = board.data;
    if (!b) return [];
    const skew = Date.parse(b.serverNow) - b.receivedAt;
    const needle = q.trim().toLowerCase();
    return b.members
      .filter((m) => (!team || m.teamIds.includes(team)) && (!needle || m.name.toLowerCase().includes(needle) || (m.jobTitle ?? '').toLowerCase().includes(needle)))
      .map((m) => {
        const elapsed = m.running ? Math.max(0, Math.floor((now + skew - Date.parse(m.running.startedAt as unknown as string)) / 1000)) : null;
        return { ...m, elapsed, today: m.todaySeconds + (elapsed ?? 0) };
      })
      .sort((a, b) => {
        const v = (r: Row) => sort.key === 'name' ? r.name.toLowerCase() : sort.key === 'working' ? (r.running ? 1 : 0) * 1e9 + r.today : r[sort.key];
        const x = v(a), y = v(b);
        return (x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name)) * sort.dir;
      });
  }, [board.data, q, team, sort, now]);

  const o = overview.data;
  const working = rows.filter((r) => r.running).length;

  // FR-7.7: export exactly what is on screen (already limited to the requester's scope by the server).
  function exportCsv() {
    const esc = csvCell;
    const head = ['Member', 'Job title', 'Presence', 'Clocked in', 'Late (min)', 'Working on', 'Stage', 'Running for (min)', 'Today (min)', 'Open assignments', 'Open bugs'];
    const lines = rows.map((r) => [r.name, r.jobTitle, PRESENCE_LABEL[r.presence], timeOf(r.workday?.clockInAt as unknown as string | null), r.workday?.lateMinutes ?? '', r.running ? `${r.running.projectKey}-${r.running.number} ${r.running.title}` : '', r.running?.stageName ?? '',
      r.elapsed != null ? Math.round(r.elapsed / 60) : '', Math.round(r.today / 60), r.openAssignments, r.openBugs].map(esc).join(','));
    const blob = new Blob([[head.map(esc).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `muster-board-${new Date().toISOString().slice(0, 10)}.csv` });
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const th = (key: SortKey, label: string, cls = '') => (
    <th className={cx('font-medium px-3 py-2.5', cls)} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className="inline-flex items-center gap-1 hover:text-text cursor-pointer uppercase tracking-wider" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === 'name' ? 1 : -1 }))}>
        {label}{sort.key === key && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );

  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="text-[13px] text-muted mt-1">
            {board.data ? <><span className="text-success font-medium">{working} working now</span> · {rows.length} {rows.length === 1 ? 'person' : 'people'} in view · updates every 15 seconds</> : 'Loading your team…'}
          </p>
        </div>
      </header>

      {o && (o.stuck.length > 0 || o.overdue.length > 0 || o.timers.length > 0 || o.late.length > 0 || o.notClockedIn.length > 0) && (
        <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-4" aria-label="Alerts">
          <AlertCard icon={<Hourglass className="size-4" />} title="Stuck in a stage" tone="warning" empty="Nothing stuck"
            items={o.stuck.map((t) => ({ key: t.id, to: `/o/${slug}/p/${t.projectKey}?task=${t.id}`, label: `${t.projectKey}-${t.number} ${t.title}`, meta: `${t.stageName} · ${t.daysInStage} working days` }))} />
          <AlertCard icon={<CalendarX2 className="size-4" />} title="Overdue" tone="danger" empty="Nothing overdue"
            items={o.overdue.map((t) => ({ key: t.id, to: `/o/${slug}/p/${t.projectKey}?task=${t.id}`, label: `${t.projectKey}-${t.number} ${t.title}`, meta: `Due ${relativeTime(t.dueAt as unknown as string)} · ${t.stageName}` }))} />
          <AlertCard icon={<AlarmClock className="size-4" />} title="Timers to check" tone="accent" empty="All timers look fine"
            items={o.timers.map((t) => ({ key: t.m, to: `/o/${slug}/dashboard/m/${t.m}`, label: t.memberName, meta: `${t.projectKey}-${t.number} · ${t.promptedAt ? 'not answering “Still working?”' : `running since ${new Date(t.startedAt as unknown as string).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`}` }))} />
          <AlertCard icon={<Clock3 className="size-4" />} title="Late today" tone="warning" empty="Everyone was on time"
            items={[...o.notClockedIn.map((n) => ({ key: n.m, to: `/o/${slug}/dashboard/m/${n.m}`, label: n.memberName, meta: 'Not clocked in yet' })),
              ...o.late.map((l) => ({ key: l.m, to: `/o/${slug}/dashboard/m/${l.m}`, label: l.memberName, meta: `Clocked in ${timeOf(l.clockInAt as unknown as string)} · ${l.lateMinutes} min late` }))]} />
        </section>
      )}

      <Card>
        <div className="flex flex-wrap items-center gap-2 px-5 py-3.5 border-b border-border">
          <h2 className="font-semibold mr-2">Live board</h2>
          <div className="relative flex-1 min-w-40 max-w-72">
            <Search className="size-4 text-faint absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" aria-label="Search people" className="pl-9 h-8 text-[13px]" />
          </div>
          {teams.length > 0 && (
            <Select aria-label="Team" className="w-auto! h-8 text-[13px]" value={team} onChange={(e) => setTeam(e.target.value)}>
              <option value="">All teams</option>
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          )}
          <span className="flex-1" />
          <button onClick={exportCsv} disabled={!rows.length} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] text-muted hover:text-text hover:bg-surface-3 disabled:opacity-50 cursor-pointer">
            <Download className="size-4" />Export CSV
          </button>
        </div>
        {board.isPending ? <div className="py-16 grid place-items-center"><Spinner /></div>
          : board.isError ? <div className="p-5"><Notice tone="danger">{errorMessage(board.error)}</Notice></div>
          : !board.data.members.length ? <EmptyState icon={<Search className="size-5" />} title="Nobody on your board yet">People appear here when they report to you or join a team you lead.</EmptyState>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="text-faint text-[11.5px] border-b border-border text-left">
                    {th('name', 'Member', 'pl-5')}
                    {th('working', 'Working on')}
                    {th('today', 'Today', 'text-right')}
                    {th('openAssignments', 'Open work', 'text-right')}
                    {th('openBugs', 'Bugs', 'text-right pr-5')}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((r) => (
                    <tr key={r.id} className="hover:bg-surface-2">
                      <td className="pl-5 pr-3 py-2.5">
                        <Link to={`/o/${slug}/dashboard/m/${r.id}`} className="flex items-center gap-2.5 min-w-0 group">
                          <PresenceAvatar name={r.name} state={r.presence} />
                          <span className="min-w-0">
                            <span className="block font-medium truncate group-hover:underline">{r.name}</span>
                            <span className="block text-[11.5px] text-faint truncate">
                              {r.workday ? <span className={r.workday.lateMinutes ? 'text-warning' : ''}>{r.workday.clockOutAt ? `Out ${timeOf(r.workday.clockOutAt as unknown as string)}` : `In ${timeOf(r.workday.clockInAt as unknown as string)}`}{r.workday.lateMinutes ? ` · ${r.workday.lateMinutes}m late` : ''}</span> : 'Not clocked in'}
                              {' · '}{r.jobTitle ?? ROLE_LABEL[r.role]}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td className="px-3 py-2.5 max-w-[340px]">
                        {r.running ? (
                          <Link to={`/o/${slug}/p/${r.running.projectKey}?task=${r.running.taskId}`} className="flex items-center gap-2 min-w-0 hover:underline">
                            <span className="font-mono text-[12px] text-accent-text shrink-0">{r.running.projectKey}-{r.running.number}</span>
                            <span className="truncate">{r.running.title}</span>
                            {r.running.stageName && <span className="hidden lg:inline shrink-0"><StageChip name={r.running.stageName} color={r.running.stageColor} /></span>}
                            <span className={cx('shrink-0 tabular-nums text-[12px]', r.running.promptedAt ? 'text-warning' : 'text-success')}>{hm(r.elapsed)}</span>
                          </Link>
                        ) : <span className="text-faint">{PRESENCE_LABEL[r.presence]}{r.presence === 'offline' && r.lastSeenAt ? ` · last seen ${relativeTime(r.lastSeenAt)}` : r.lastStoppedAt ? ` · timer stopped ${relativeTime(r.lastStoppedAt)}` : ''}{r.statusText ? ` · ${r.statusText}` : ''}</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{r.today ? hm(r.today) : <span className="text-faint">—</span>}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{r.openAssignments || <span className="text-faint">0</span>}</td>
                      <td className="pl-3 pr-5 py-2.5 text-right">{r.openBugs ? <BugCount n={r.openBugs} /> : <span className="text-faint">0</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>

      <Card>
        <CardHeader title="Pipeline overview" description="Open tasks per stage in the projects you oversee. Stuck = longer than the project’s limit in one stage (working days)." />
        {!o ? <div className="py-10 grid place-items-center">{overview.isError ? <Notice tone="danger">{errorMessage(overview.error)}</Notice> : <Spinner />}</div>
          : !o.projects.length ? <EmptyState icon={<Hourglass className="size-5" />} title="No projects to oversee" />
          : (
            <ul className="divide-y divide-border">
              {o.projects.map((p) => {
                const max = Math.max(1, ...p.stages.map((s) => s.count));
                return (
                  <li key={p.id} className="px-5 py-4">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-3">
                      <Link to={`/o/${slug}/p/${p.key}`} className="font-medium hover:underline"><span className="font-mono text-[12px] text-muted mr-1.5">{p.key}</span>{p.name}</Link>
                      <span className="text-[12.5px] text-muted">{p.open} open</span>
                      {p.stuck > 0 && <span className="text-[12.5px] text-warning">{p.stuck} stuck</span>}
                      {p.overdue > 0 && <span className="text-[12.5px] text-danger">{p.overdue} overdue</span>}
                      <span className="flex-1" />
                      <span className="text-[11.5px] text-faint">stuck after {p.stuckAfterDays} working days</span>
                    </div>
                    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(1, p.stages.length)}, minmax(0, 1fr))` }}>
                      {p.stages.map((s) => (
                        <div key={s.id} className="min-w-0">
                          <div className="h-16 rounded-md bg-surface-2 border border-border flex items-end overflow-hidden" title={`${s.count} in ${s.name}`}>
                            <div className="w-full rounded-t-sm transition-all" style={{ height: `${(s.count / max) * 100}%`, background: s.color ?? 'var(--color-accent)', opacity: s.count ? 0.75 : 0 }} />
                          </div>
                          <p className="mt-1.5 text-[12px] truncate"><span className="font-semibold tabular-nums mr-1">{s.count}</span><span className="text-muted">{s.name}</span></p>
                          {s.blocked > 0 && <p className="text-[11px] text-danger">{s.blocked} blocked by bugs</p>}
                        </div>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
      </Card>
    </div>
  );
}

function AlertCard({ icon, title, tone, items, empty }: {
  icon: React.ReactNode; title: string; tone: 'warning' | 'danger' | 'accent'; empty: string;
  items: { key: string; to: string; label: string; meta: string }[];
}) {
  const color = { warning: 'text-warning', danger: 'text-danger', accent: 'text-accent-text' }[tone];
  return (
    <Card className="p-4">
      <div className={cx('flex items-center gap-2 text-[13px] font-semibold', color)}>{icon}{title}<span className="ml-auto tabular-nums">{items.length}</span></div>
      {!items.length ? <p className="text-[12.5px] text-faint mt-2">{empty}</p> : (
        <ul className="mt-2.5 space-y-1.5">
          {items.slice(0, 4).map((i) => (
            <li key={i.key}>
              <Link to={i.to} className="block rounded-md -mx-1.5 px-1.5 py-1 hover:bg-surface-3">
                <span className="block text-[13px] truncate">{i.label}</span>
                <span className="block text-[11.5px] text-muted truncate">{i.meta}</span>
              </Link>
            </li>
          ))}
          {items.length > 4 && <li className="text-[12px] text-faint">+{items.length - 4} more</li>}
        </ul>
      )}
    </Card>
  );
}
