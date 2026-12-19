// Module 13 — scorecards, rankings and team reports (FR-13.1–13.6).
// Fair by design: every dimension is shown separately, the composite always comes with its breakdown, effort is
// context only, and members see exactly their own numbers.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import { atLeast, MIN_PASSED_FOR_SCORE, SCORE_DIMENSIONS, SCORE_LABEL, type ScoreDimension } from '@muster/shared/client';
import { api, errorMessage, unwrap } from '../../lib/api';
import { csvCell } from '../../lib/tz';
import { Button, Card, CardHeader, cx, Notice, Select, Spinner } from '../../components/ui';
import { useShell } from './AppShell';

const fetchScores = (slug: string, days: number) => unwrap(api.o[':slug'].insights.scorecards.$get({ param: { slug }, query: { days: String(days) } }));
const fetchReport = (slug: string, teamId: string, weeks: number) =>
  unwrap(api.o[':slug'].insights.reports.$get({ param: { slug }, query: { ...(teamId ? { teamId } : {}), weeks: String(weeks) } }));
type Scores = Awaited<ReturnType<typeof fetchScores>>;
type Person = NonNullable<Scores['me']>;
type Report = Awaited<ReturnType<typeof fetchReport>>;

const KIND_LABEL: Record<string, string> = { work: 'Builders', review: 'Reviewers', qa: 'Testers', approval: 'Approvers', done: 'Closers' };
const HINT: Record<ScoreDimension, string> = {
  output: 'Stages passed, sized by estimate (½–16 h; 1 when no estimate)',
  firstPassYield: 'Stages passed that were never sent back',
  bugRate: 'Confirmed bugs per finished task, weighted by severity. Lower is better',
  timeliness: 'Finished tasks done by their due date',
  punctuality: 'Workdays started on time',
  estimateAccuracy: 'How close tracked time came to the estimate',
};
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);
export const formatValue = (d: ScoreDimension, v: number | null) =>
  v === null ? '—' : d === 'output' ? v.toFixed(1) : d === 'bugRate' ? v.toFixed(2) : pct(v);
const groupLabel = (c: Person) => `${c.team?.name ?? 'No team'} · ${c.kind ? KIND_LABEL[c.kind] ?? c.kind : 'No passed stages'}`;

function saveCsv(name: string, head: string[], rows: unknown[][]) {
  const text = [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })), download: name });
  a.click(); URL.revokeObjectURL(a.href);
}

export default function InsightsPage() {
  const { org } = useShell();
  const sup = atLeast(org.role, 'supervisor');
  const [tab, setTab] = useState<'scores' | 'reports'>('scores');
  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Insights</h1>
          <p className="text-[13px] text-muted mt-1">Output and quality, not hours. Every number here is one the person can see about themselves.</p>
        </div>
        {sup && (
          <div role="tablist" data-print-hide className="flex rounded-lg border border-border bg-surface-1 p-0.5 text-[13px]">
            {([['scores', 'Scorecards'], ['reports', 'Team reports']] as const).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className={cx('h-8 px-3 rounded-md cursor-pointer', tab === k ? 'bg-surface-3 text-text font-medium' : 'text-muted hover:text-text')}>{l}</button>
            ))}
          </div>
        )}
      </header>
      {tab === 'scores' || !sup ? <ScoresTab slug={org.slug} /> : <ReportsTab slug={org.slug} />}
    </div>
  );
}

// ── Scorecards ──

function ScoresTab({ slug }: { slug: string }) {
  const [days, setDays] = useState<7 | 30>(30);
  const q = useQuery({ queryKey: ['org', slug, 'insights', 'scores', days], queryFn: () => fetchScores(slug, days), staleTime: 60_000 });
  return (
    <>
      <div data-print-hide className="flex items-center gap-2">
        <Select aria-label="Window" value={days} onChange={(e) => setDays(Number(e.target.value) as 7 | 30)} className="w-auto! min-w-44">
          <option value={30}>Last 30 days</option>
          <option value={7}>Top this week (7 days)</option>
        </Select>
        <Button variant="ghost" size="sm" onClick={() => window.print()}><Printer className="size-4" /><span className="whitespace-nowrap">Print / PDF</span></Button>
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Notice tone="danger">{errorMessage(q.error)}</Notice> : (
        <>
          {q.data.me && (
            <Card>
              <CardHeader title="Your scorecard" description={`${days === 30 ? 'Rolling 30 days' : 'Last 7 days'}. Your Supervisor sees exactly these numbers.`} />
              <div className="px-5 pb-5"><Scorecard card={q.data.me} weights={q.data.weights} /></div>
            </Card>
          )}
          {q.data.canRank && <Ranking data={q.data} days={days} />}
        </>
      )}
    </>
  );
}

function Scorecard({ card, weights }: { card: Person; weights: Record<ScoreDimension, number> }) {
  const c = card.counts;
  return (
    <div className="grid md:grid-cols-[200px_1fr] gap-6">
      <div>
        <p className="text-[12px] text-faint uppercase tracking-wide">Muster Score</p>
        {card.score !== null ? (
          <>
            <p className="text-5xl font-semibold tabular-nums mt-1">{card.score}</p>
            <p className="text-[12.5px] text-muted mt-1">out of 100, against {groupLabel(card).toLowerCase()}</p>
          </>
        ) : (
          <>
            <p className="text-2xl font-semibold mt-1 text-muted">No score yet</p>
            <p className="text-[12.5px] text-muted mt-1">
              {card.noScoreReason === 'no_peers'
                ? 'Nobody else in this team does the same kind of work, so there is no one to compare with.'
                : `Needs ${MIN_PASSED_FOR_SCORE} passed stages in the window; ${c.passed} so far.`}
            </p>
          </>
        )}
        <dl className="mt-4 space-y-1 text-[12.5px]">
          <div className="flex justify-between"><dt className="text-faint">Tracked</dt><dd className="tabular-nums">{card.effort.trackedHours} h</dd></div>
          <div className="flex justify-between"><dt className="text-faint">At work</dt><dd className="tabular-nums">{card.effort.attendedHours} h</dd></div>
          <p className="text-[11.5px] text-faint pt-1">Effort is context. It is never scored.</p>
        </dl>
      </div>
      <table className="w-full text-[13px]">
        <caption className="sr-only">Score breakdown</caption>
        <thead>
          <tr className="text-[11.5px] text-faint text-left">
            <th className="font-normal pb-2">Dimension</th><th className="font-normal pb-2 text-right">Value</th>
            <th className="font-normal pb-2 pl-4 w-[38%]">Compared with peers</th><th className="font-normal pb-2 text-right">Weight</th>
          </tr>
        </thead>
        <tbody>
          {SCORE_DIMENSIONS.map((d) => {
            const p = card.percentiles?.[d] ?? null;
            return (
              <tr key={d} className="border-t border-border">
                <td className="py-2.5"><span className="block">{SCORE_LABEL[d]}</span><span className="block text-[11.5px] text-faint">{HINT[d]}</span></td>
                <td className="py-2.5 text-right tabular-nums font-medium">{formatValue(d, card.values[d])}</td>
                <td className="py-2.5 pl-4">
                  {p === null ? <span className="text-faint text-[12px]">—</span> : (
                    <div className="flex items-center gap-2" title={`Better than ${p}% of peers`}>
                      <div className="h-2 flex-1 rounded-full bg-surface-3 overflow-hidden"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(p, 2)}%` }} /></div>
                      <span className="w-9 text-right tabular-nums text-[12px] text-muted">{p}</span>
                    </div>
                  )}
                </td>
                <td className="py-2.5 text-right tabular-nums text-muted">{weights[d] ? `${weights[d]}%` : 'shown only'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="md:col-span-2 text-[11.5px] text-faint -mt-2">
        {c.passed} stages passed ({c.firstPass} first time) · {c.tasksCompleted} tasks finished, {c.onTime} of {c.withDue} on time · {c.bugs} confirmed bugs · late on {c.lateDays} of {c.workdays} workdays
      </p>
    </div>
  );
}

function Ranking({ data, days }: { data: Scores; days: number }) {
  const groups = useMemo(() => {
    const m = new Map<string, { label: string; cards: Person[] }>();
    for (const c of data.members) {
      const g = m.get(c.group) ?? { label: groupLabel(c), cards: [] };
      g.cards.push(c); m.set(c.group, g);
    }
    return [...m.entries()].sort((a, b) => b[1].cards.length - a[1].cards.length);
  }, [data.members]);
  const [group, setGroup] = useState('');
  const [by, setBy] = useState<'score' | ScoreDimension>('score');
  const [open, setOpen] = useState<string | null>(null);
  const current = groups.find(([k]) => k === group) ?? groups[0];
  // Rank by percentile (direction already handled, bug rate inverted), people without enough data last.
  const rank = (c: Person) => (by === 'score' ? c.score : c.percentiles?.[by] ?? null);
  const rows = [...(current?.[1].cards ?? [])].sort((a, b) => (rank(b) ?? -1) - (rank(a) ?? -1) || b.counts.passed - a.counts.passed);

  const exportCsv = () => saveCsv(`scorecards-${days}d.csv`,
    ['Member', 'Group', 'Score', ...SCORE_DIMENSIONS.flatMap((d) => [SCORE_LABEL[d], `${SCORE_LABEL[d]} percentile`]), 'Stages passed', 'Tracked hours', 'Attended hours'],
    data.members.map((c) => [c.name, groupLabel(c), c.score ?? '', ...SCORE_DIMENSIONS.flatMap((d) => [formatValue(d, c.values[d]), c.percentiles?.[d] ?? '']), c.counts.passed, c.effort.trackedHours, c.effort.attendedHours]));

  if (!groups.length) return <Card><p className="p-6 text-[13px] text-muted">Nobody in your scope yet.</p></Card>;
  return (
    <Card>
      <CardHeader title={days === 7 ? 'Top this week' : 'Ranking'} description="People are compared only with others in the same team doing the same kind of work."
        action={<Button data-print-hide variant="secondary" size="sm" onClick={exportCsv}><Download className="size-4" />CSV</Button>} />
      <div data-print-hide className="flex flex-wrap gap-2 px-5 pb-3">
        <Select aria-label="Comparison group" value={current?.[0]} onChange={(e) => { setGroup(e.target.value); setOpen(null); }} className="w-auto! min-w-44">
          {groups.map(([k, g]) => <option key={k} value={k}>{g.label} ({g.cards.length})</option>)}
        </Select>
        <Select aria-label="Rank by" value={by} onChange={(e) => setBy(e.target.value as typeof by)} className="w-auto! min-w-44">
          <option value="score">Rank by Muster Score</option>
          {SCORE_DIMENSIONS.map((d) => <option key={d} value={d}>Rank by {SCORE_LABEL[d].toLowerCase()}</option>)}
        </Select>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px] min-w-[760px]">
          <thead>
            <tr className="text-[11.5px] text-faint text-left border-y border-border bg-surface-2/50">
              <th className="font-normal py-2 pl-5 w-10">#</th><th className="font-normal py-2">Member</th><th className="font-normal py-2 text-right">Score</th>
              {SCORE_DIMENSIONS.map((d) => <th key={d} className="font-normal py-2 text-right">{SCORE_LABEL[d]}</th>)}
              <th className="font-normal py-2 pr-5 text-right">Effort</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c, i) => (
              <RankRow key={c.memberId} c={c} i={rank(c) === null ? null : i + 1} open={open === c.memberId} toggle={() => setOpen(open === c.memberId ? null : c.memberId)} weights={data.weights} />
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function RankRow({ c, i, open, toggle, weights }: { c: Person; i: number | null; open: boolean; toggle: () => void; weights: Record<ScoreDimension, number> }) {
  return (
    <>
      <tr className="border-b border-border hover:bg-surface-2 cursor-pointer" onClick={toggle} aria-expanded={open}>
        <td className="py-2.5 pl-5 tabular-nums text-faint">{i ?? '–'}</td>
        <td className="py-2.5"><button className="text-left font-medium hover:underline cursor-pointer">{c.name}</button></td>
        <td className="py-2.5 text-right tabular-nums font-semibold">{c.score ?? <span className="text-faint font-normal text-[12px]">{c.noScoreReason === 'no_peers' ? 'no peers' : 'not enough data'}</span>}</td>
        {SCORE_DIMENSIONS.map((d) => (
          <td key={d} className="py-2.5 text-right tabular-nums">
            {formatValue(d, c.values[d])}
            {c.percentiles?.[d] != null && <span className="block text-[11px] text-faint">p{c.percentiles[d]}</span>}
          </td>
        ))}
        <td className="py-2.5 pr-5 text-right tabular-nums text-muted">{c.effort.trackedHours} h</td>
      </tr>
      {open && <tr className="border-b border-border bg-surface-2/40"><td colSpan={10} className="px-5 py-5"><Scorecard card={c} weights={weights} /></td></tr>}
    </>
  );
}

// ── Team reports ──

function ReportsTab({ slug }: { slug: string }) {
  const [teamId, setTeamId] = useState('');
  const [weeks, setWeeks] = useState(12);
  const [table, setTable] = useState(false);
  const q = useQuery({ queryKey: ['org', slug, 'insights', 'report', teamId, weeks], queryFn: () => fetchReport(slug, teamId, weeks), staleTime: 60_000, placeholderData: (p) => p });
  const r = q.data;
  const exportCsv = (rep: Report) => {
    saveCsv(`team-report-weeks.csv`, ['Week starting', 'Tasks finished', 'Bugs raised', 'Bugs confirmed', 'Bugs per finished task'],
      rep.weeks.map((w) => [w.week, w.completed, w.bugsRaised, w.bugsConfirmed, w.bugRate ?? '']));
    saveCsv(`team-report-stages.csv`, ['Pipeline', 'Stage', 'Avg hours in stage', 'Passed on', 'Sent back to it', 'Rework rate', 'Sent back from it'],
      rep.stages.map((s) => [s.pipeline, s.stage, s.avgHours ?? '', s.passes, s.sentBackTo, s.reworkRate === null ? '' : pct(s.reworkRate), s.sentBackFrom]));
  };
  return (
    <>
      <div data-print-hide className="flex flex-wrap items-center gap-2">
        <Select aria-label="Team" value={teamId} onChange={(e) => setTeamId(e.target.value)} className="w-auto! min-w-44">
          {(r?.allTeams ?? true) && <option value="">Whole organization</option>}
          {!r?.allTeams && <option value="">All my teams</option>}
          {r?.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
        <Select aria-label="Period" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} className="w-auto! min-w-44">
          {[4, 8, 12, 26].map((w) => <option key={w} value={w}>Last {w} weeks</option>)}
        </Select>
        <Button variant="ghost" size="sm" onClick={() => setTable((t) => !t)}>{table ? 'Show charts' : 'Show as table'}</Button>
        <div className="flex-1" />
        {r && <Button variant="secondary" size="sm" onClick={() => exportCsv(r)}><Download className="size-4" />CSV</Button>}
        <Button variant="ghost" size="sm" onClick={() => window.print()}><Printer className="size-4" /><span className="whitespace-nowrap">Print / PDF</span></Button>
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Notice tone="danger">{errorMessage(q.error)}</Notice> : r && (
        <>
          {table ? (
            <Card>
              <CardHeader title="Weekly numbers" />
              <div className="overflow-x-auto px-5 pb-5">
                <table className="w-full text-[13px]">
                  <thead><tr className="text-[11.5px] text-faint text-left"><th className="font-normal pb-2">Week starting</th><th className="font-normal pb-2 text-right">Tasks finished</th><th className="font-normal pb-2 text-right">Bugs raised</th><th className="font-normal pb-2 text-right">Confirmed</th><th className="font-normal pb-2 text-right">Bugs per task</th></tr></thead>
                  <tbody>{r.weeks.map((w) => (
                    <tr key={w.week} className="border-t border-border"><td className="py-2">{weekLabel(w.week)}</td><td className="py-2 text-right tabular-nums">{w.completed}</td><td className="py-2 text-right tabular-nums">{w.bugsRaised}</td><td className="py-2 text-right tabular-nums">{w.bugsConfirmed}</td><td className="py-2 text-right tabular-nums">{w.bugRate ?? '—'}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </Card>
          ) : (
            <div className="grid md:grid-cols-2 gap-6">
              <Card><CardHeader title="Throughput" description="Tasks finished per week" />
                <div className="px-5 pb-5"><WeekBars data={r.weeks.map((w) => ({ week: w.week, v: w.completed }))} unit="tasks" /></div></Card>
              <Card><CardHeader title="Bugs raised" description="Per week, on this team's tasks" />
                <div className="px-5 pb-5"><WeekBars data={r.weeks.map((w) => ({ week: w.week, v: w.bugsRaised, note: `${w.bugsConfirmed} confirmed${w.bugRate !== null ? ` · ${w.bugRate} per finished task` : ''}` }))} unit="bugs" /></div></Card>
            </div>
          )}
          <Card>
            <CardHeader title="Stages" description="Where time goes and where work comes back. High rework points at the process, not one person." />
            {!r.stages.length ? <p className="px-5 pb-5 text-[13px] text-muted">No stage changes in this period.</p> : (
              <div className="overflow-x-auto pb-2">
                <table className="w-full text-[13px] min-w-[620px]">
                  <thead><tr className="text-[11.5px] text-faint text-left border-y border-border bg-surface-2/50">
                    <th className="font-normal py-2 pl-5">Stage</th><th className="font-normal py-2 text-right">Avg time in stage</th><th className="font-normal py-2 text-right">Passed on</th>
                    <th className="font-normal py-2 text-right" title="Work passed out of this stage that came back to it">Rework rate</th><th className="font-normal py-2 pr-5 text-right" title="Send-backs this stage raised">Sent back from it</th>
                  </tr></thead>
                  <tbody>{r.stages.map((s) => (
                    <tr key={s.stageId} className="border-b border-border">
                      <td className="py-2.5 pl-5">{s.stage}{new Set(r.stages.map((x) => x.pipeline)).size > 1 && <span className="text-faint text-[12px]"> · {s.pipeline}</span>}</td>
                      <td className="py-2.5 text-right tabular-nums">{s.avgHours === null ? '—' : s.avgHours < 48 ? `${s.avgHours} h` : `${(s.avgHours / 24).toFixed(1)} d`}</td>
                      <td className="py-2.5 text-right tabular-nums">{s.passes}</td>
                      <td className={cx('py-2.5 text-right tabular-nums', (s.reworkRate ?? 0) >= 0.25 && 'text-warning font-medium')}>{pct(s.reworkRate)}<span className="text-faint text-[11.5px]"> ({s.sentBackTo})</span></td>
                      <td className="py-2.5 pr-5 text-right tabular-nums">{s.sentBackFrom}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

const weekLabel = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** One series, one hue: thin bars from a shared baseline, hover for the exact number. */
function WeekBars({ data, unit }: { data: { week: string; v: number; note?: string }[]; unit: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.v));
  const W = 380, H = 130, gap = 2, bw = W / data.length;
  const every = Math.ceil(data.length / 5);
  const h = hover === null ? null : data[hover]!;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H + 22}`} className="w-full h-auto" role="img" aria-label={`${unit} per week, highest ${max}`} onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={W} y1={H} y2={H} stroke="var(--color-border-strong)" />
        <text x={0} y={10} fontSize={11} fill="var(--color-faint)">{max}</text>
        <line x1={22} x2={W} y1={6} y2={6} stroke="var(--color-border)" strokeDasharray="2 4" />
        {data.map((d, i) => {
          const bh = (d.v / max) * (H - 10);
          const w = Math.max(2, Math.min(bw - gap * 2, 28)), x = i * bw + (bw - w) / 2;
          return (
            <g key={d.week} onMouseEnter={() => setHover(i)}>
              <rect x={i * bw} y={0} width={bw} height={H} fill="transparent" />
              {d.v > 0 && <path d={`M${x},${H} v${-(bh - 4)} q0,-4 4,-4 h${w - 8} q4,0 4,4 v${bh - 4} z`} fill="var(--color-accent)" opacity={hover === null || hover === i ? 1 : 0.45} />}
              {i % every === 0 && <text x={i * bw + bw / 2} y={H + 16} fontSize={11} textAnchor="middle" fill="var(--color-faint)">{weekLabel(d.week)}</text>}
            </g>
          );
        })}
      </svg>
      {h && hover !== null && (
        <div className={cx('pointer-events-none absolute top-0 rounded-lg', hover < 2 ? '' : hover > data.length - 3 ? '-translate-x-full' : '-translate-x-1/2', ' bg-surface-3 border border-border-strong px-2.5 py-1.5 text-[12px] shadow-xl whitespace-nowrap')}
          style={{ left: `${((hover + 0.5) / data.length) * 100}%` }}>
          <span className="text-faint">Week of {weekLabel(h.week)}</span>
          <span className="block font-medium tabular-nums">{h.v} {h.v === 1 ? unit.replace(/s$/, '') : unit}</span>
          {h.note && <span className="block text-faint">{h.note}</span>}
        </div>
      )}
    </div>
  );
}
