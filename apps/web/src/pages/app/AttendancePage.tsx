// Module 10 — FR-10.8 attendance reports (me, a member, a team; any range; CSV), FR-10.7 corrections, FR-10.9 holidays.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarCheck, Download, Plus, Trash2 } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { atLeast, DAY_STATUS_LABEL, type DayStatus } from '@muster/shared/client';
import { timeOf } from '../../components/attendance';
import { Dialog } from '../../components/overlays';
import { hm } from '../../components/timer';
import { Badge, Button, Card, CardHeader, cx, EmptyState, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { csvCell, zonedInstant } from '../../lib/tz';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { membersQuery, teamsQuery } from '../../lib/queries';
import { useShell } from './AppShell';

const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const addDays = (date: string, n: number) => iso(new Date(new Date(`${date}T12:00:00`).getTime() + n * 86_400_000));
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const label = (date: string) => dayFmt.format(new Date(`${date}T12:00:00`));

const TONE: Record<DayStatus, string> = {
  present: 'text-success', late: 'text-warning', absent: 'text-danger', holiday: 'text-accent-text', off: 'text-faint', pending: 'text-muted', future: 'text-faint', not_joined: 'text-faint',
};
const LETTER: Record<DayStatus, string> = { present: 'P', late: 'L', absent: 'A', holiday: 'H', off: '·', pending: '…', future: '', not_joined: '' };

function presets() {
  const today = iso(new Date());
  const d = new Date();
  const monthStart = iso(new Date(d.getFullYear(), d.getMonth(), 1));
  const lastStart = iso(new Date(d.getFullYear(), d.getMonth() - 1, 1));
  const lastEnd = iso(new Date(d.getFullYear(), d.getMonth(), 0));
  const monday = addDays(today, -((d.getDay() + 6) % 7));
  return { week: [monday, today], month: [monthStart, today], last: [lastStart, lastEnd] } as Record<string, [string, string]>;
}

export default function AttendancePage() {
  const { org } = useShell();
  const slug = org.slug;
  const sup = atLeast(org.role, 'supervisor');
  const [params, setParams] = useSearchParams();
  const p = presets();
  const from = params.get('from') ?? p.month![0];
  const to = params.get('to') ?? p.month![1];
  const who = params.get('who') ?? ''; // '' = me, 'm:<id>' or 't:<id>'
  const set = (patch: Record<string, string>) => setParams((x) => { const n = new URLSearchParams(x); for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); } return n; }, { replace: true });
  const members = useQuery({ ...membersQuery(slug), enabled: sup }).data?.members ?? [];
  const teams = useQuery({ ...teamsQuery(slug), enabled: sup }).data?.teams ?? [];
  const [fixing, setFixing] = useState<string | null>(null);

  const query = { from, to, ...(who.startsWith('m:') ? { memberId: who.slice(2) } : who.startsWith('t:') ? { teamId: who.slice(2) } : {}) };
  const q = useQuery({
    queryKey: ['org', slug, 'attendance', 'report', query],
    queryFn: () => unwrap(api.o[':slug'].attendance.report.$get({ param: { slug }, query })),
  });
  const r = q.data;
  const single = r && !who.startsWith('t:') ? r.members[0] : undefined;
  const mine = !who || who === `m:${org.membershipId}`;

  function csv() {
    if (!r) return;
    const esc = csvCell;
    const head = ['Member', 'Date', 'Status', 'Clock in', 'Clock out', 'Worked (min)', 'Break (min)', 'Late (min)', 'Early leave (min)', 'Needs review'];
    const lines = r.members.flatMap((m) => m.days.filter((d) => d.status !== 'future' && d.status !== 'not_joined').map((d) => [
      m.name, d.date, DAY_STATUS_LABEL[d.status] + (d.holiday ? ` (${d.holiday})` : ''), timeOf(d.clockInAt as unknown as string), timeOf(d.clockOutAt as unknown as string),
      Math.round(d.workedSeconds / 60), Math.round(d.breakSeconds / 60), d.lateMinutes, d.earlyLeaveMinutes, d.needsReview ? 'yes' : '',
    ].map(esc).join(',')));
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([[head.map(esc).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' })), download: `attendance-${from}-to-${to}.csv` });
    a.click(); URL.revokeObjectURL(a.href);
  }

  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Attendance</h1>
        <p className="text-[13px] text-muted mt-1">Clock-ins, breaks, late arrivals and absences. Holidays and days off never count as absences.</p>
      </header>

      <Card>
        <div className="flex flex-wrap items-center gap-2 px-5 py-3.5 border-b border-border">
          {sup && (
            <Select aria-label="Whose attendance" className="w-auto! h-8 text-[13px]" value={who} onChange={(e) => set({ who: e.target.value })}>
              <option value="">Me</option>
              {teams.length > 0 && <optgroup label="Teams">{teams.map((t) => <option key={t.id} value={`t:${t.id}`}>{t.name}</option>)}</optgroup>}
              <optgroup label="People">{members.filter((m) => m.status === 'active' && m.id !== org.membershipId).map((m) => <option key={m.id} value={`m:${m.id}`}>{m.fullName}</option>)}</optgroup>
            </Select>
          )}
          {(['week', 'month', 'last'] as const).map((k) => (
            <button key={k} onClick={() => set({ from: p[k]![0], to: p[k]![1] })} className={cx('h-8 px-3 rounded-lg text-[13px] cursor-pointer',
              from === p[k]![0] && to === p[k]![1] ? 'bg-accent-soft text-text' : 'text-muted hover:text-text hover:bg-surface-3')}>
              {{ week: 'This week', month: 'This month', last: 'Last month' }[k]}
            </button>
          ))}
          <Input type="date" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && set({ from: e.target.value })} className="w-auto! h-8 text-[13px]" />
          <span className="text-faint">–</span>
          <Input type="date" aria-label="To" value={to} min={from} onChange={(e) => e.target.value && set({ to: e.target.value })} className="w-auto! h-8 text-[13px]" />
          <span className="flex-1" />
          <button onClick={csv} disabled={!r?.members.length} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] text-muted hover:text-text hover:bg-surface-3 disabled:opacity-50 cursor-pointer"><Download className="size-4" />Export CSV</button>
        </div>

        {q.isPending ? <div className="py-16 grid place-items-center"><Spinner /></div>
          : q.isError ? <div className="p-5"><Notice tone="danger">{errorMessage(q.error)}</Notice></div>
          : !r!.members.length ? <EmptyState icon={<CalendarCheck className="size-5" />} title="Nobody to show">This team has nobody in your scope.</EmptyState>
          : single ? (
            <>
              <Totals t={single.totals} />
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead><tr className="text-faint text-[11.5px] uppercase tracking-wider border-y border-border text-left">
                    <th className="font-medium pl-5 pr-3 py-2.5">Day</th><th className="font-medium px-3 py-2.5">Status</th>
                    <th className="font-medium px-3 py-2.5 text-right">In</th><th className="font-medium px-3 py-2.5 text-right">Out</th>
                    <th className="font-medium px-3 py-2.5 text-right">Break</th><th className="font-medium px-3 py-2.5 text-right">Worked</th>
                    <th className="font-medium px-3 py-2.5 text-right">Late</th><th className="font-medium px-3 py-2.5 text-right">Early</th><th className="pr-5" />
                  </tr></thead>
                  <tbody className="divide-y divide-border">
                    {[...single.days].reverse().filter((d) => d.status !== 'future' && d.status !== 'not_joined').map((d) => (
                      <tr key={d.date} className={cx(d.status === 'off' && 'opacity-60')}>
                        <td className="pl-5 pr-3 py-2 whitespace-nowrap">{label(d.date)}</td>
                        <td className={cx('px-3 py-2 font-medium whitespace-nowrap', TONE[d.status])}>
                          {DAY_STATUS_LABEL[d.status]}{d.holiday ? <span className="text-faint font-normal"> · {d.holiday}</span> : ''}
                          {d.needsReview && <Badge tone="warning" className="ml-2 h-4.5 text-[10px]">Auto clock-out</Badge>}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{timeOf(d.clockInAt as unknown as string)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{d.clockInAt && !d.clockOutAt ? <span className="text-success">now</span> : timeOf(d.clockOutAt as unknown as string)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-muted">{d.breakSeconds ? hm(d.breakSeconds) : '—'}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{d.workedSeconds ? hm(d.workedSeconds) : '—'}</td>
                        <td className={cx('px-3 py-2 text-right tabular-nums', d.lateMinutes ? 'text-warning' : 'text-faint')}>{d.lateMinutes ? `${d.lateMinutes}m` : '—'}</td>
                        <td className={cx('px-3 py-2 text-right tabular-nums', d.earlyLeaveMinutes ? 'text-warning' : 'text-faint')}>{d.earlyLeaveMinutes ? `${d.earlyLeaveMinutes}m` : '—'}</td>
                        <td className="pr-5 py-2 text-right whitespace-nowrap">
                          {mine && (d.status === 'absent' || d.status === 'late' || d.needsReview) && d.date >= addDays(r!.today, -14) && (
                            <button className="text-[12px] text-accent-text hover:underline cursor-pointer" onClick={() => setFixing(d.date)}>Request fix</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : <TeamGrid r={r!} />}
        {r && <p className="px-5 py-3 text-[11.5px] text-faint border-t border-border">Work hours {r.hours.workStart}–{r.hours.workEnd} ({r.hours.tz}); late after {r.hours.grace} minutes. Unclosed days are clocked out automatically 4 hours after the end of work and flagged.</p>}
      </Card>

      <Holidays slug={slug} />
      {fixing && r && <CorrectionDialog slug={slug} date={fixing} tz={r.hours.tz} onClose={() => setFixing(null)} />}
    </div>
  );
}

function Totals({ t }: { t: { present: number; late: number; absent: number; workedSeconds: number; lateMinutes: number } }) {
  const items = [['Days present', t.present, ''], ['Late', t.late, t.late ? 'text-warning' : ''], ['Absent', t.absent, t.absent ? 'text-danger' : ''], ['Worked', hm(t.workedSeconds), ''], ['Late minutes', t.lateMinutes, '']] as const;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 px-5 py-4">
      {items.map(([l, v, c]) => <div key={l}><p className="text-[11px] uppercase tracking-wider text-faint">{l}</p><p className={cx('text-xl font-semibold tabular-nums', c)}>{v}</p></div>)}
    </div>
  );
}

type Report = { dates: string[]; members: { id: string; name: string; days: { date: string; status: DayStatus; lateMinutes: number; holiday: string | null }[]; totals: { present: number; late: number; absent: number; workedSeconds: number } }[] };

function TeamGrid({ r }: { r: Report }) {
  const dates = r.dates.length > 45 ? r.dates.slice(-45) : r.dates;
  return (
    <div className="overflow-x-auto">
      <table className="text-[12px] border-separate border-spacing-0">
        <thead><tr className="text-faint">
          <th className="sticky left-0 bg-surface-1 text-left font-medium pl-5 pr-3 py-2 min-w-40">Member</th>
          {dates.map((d) => <th key={d} className="font-normal px-1 py-2 w-7 text-center" title={label(d)}>{Number(d.slice(8))}</th>)}
          <th className="font-medium px-3 py-2 text-right">P</th><th className="font-medium px-2 py-2 text-right">L</th><th className="font-medium px-2 py-2 text-right">A</th><th className="font-medium pl-2 pr-5 py-2 text-right">Worked</th>
        </tr></thead>
        <tbody>
          {r.members.map((m) => (
            <tr key={m.id} className="hover:bg-surface-2">
              <td className="sticky left-0 bg-surface-1 pl-5 pr-3 py-1.5 border-t border-border truncate max-w-48">{m.name}</td>
              {m.days.filter((d) => dates.includes(d.date)).map((d) => (
                <td key={d.date} title={`${label(d.date)}: ${DAY_STATUS_LABEL[d.status]}${d.holiday ? ` (${d.holiday})` : ''}${d.lateMinutes ? `, ${d.lateMinutes}m late` : ''}`}
                  className={cx('text-center border-t border-border font-semibold', TONE[d.status])}>{LETTER[d.status]}</td>
              ))}
              <td className="px-3 py-1.5 border-t border-border text-right tabular-nums">{m.totals.present}</td>
              <td className="px-2 py-1.5 border-t border-border text-right tabular-nums text-warning">{m.totals.late || ''}</td>
              <td className="px-2 py-1.5 border-t border-border text-right tabular-nums text-danger">{m.totals.absent || ''}</td>
              <td className="pl-2 pr-5 py-1.5 border-t border-border text-right tabular-nums">{hm(m.totals.workedSeconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-5 py-2 text-[11.5px] text-faint">P present · L late · A absent · H holiday · “·” day off{r.dates.length > 45 ? ' · showing the last 45 days (the CSV has them all)' : ''}</p>
    </div>
  );
}

/** FR-10.7: applied only after a Supervisor approves (it shows in their Time → Approvals). */
function CorrectionDialog({ slug, date, tz, onClose }: { slug: string; date: string; tz: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ in: '09:00', out: '18:00', reason: '' });
  const at = (hhmm: string, nextDay = false) => zonedInstant(nextDay ? addDays(date, 1) : date, hhmm, tz).toISOString();
  const run = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].attendance.corrections.$post({ param: { slug }, json: { date, clockIn: at(f.in), clockOut: at(f.out, f.out <= f.in), reason: f.reason } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['org', slug, 'time'] }); onClose(); },
  });
  const fe = fieldErrors(run.error);
  return (
    <Dialog open onClose={onClose} title={`Fix ${label(date)}`} description="Your Supervisor approves it before it changes your attendance.">
      {run.isSuccess ? null : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Clocked in" htmlFor="cf-in" error={fe.clockIn}><Input id="cf-in" type="time" value={f.in} onChange={(e) => setF({ ...f, in: e.target.value })} /></Field>
            <Field label="Clocked out" htmlFor="cf-out" error={fe.clockOut}><Input id="cf-out" type="time" value={f.out} onChange={(e) => setF({ ...f, out: e.target.value })} /></Field>
          </div>
          <Field label="Why" htmlFor="cf-why" error={fe.reason}><Input id="cf-why" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Forgot to clock in; was at the client site" /></Field>
          {run.isError && !Object.keys(fe).length && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={run.isPending} disabled={f.reason.trim().length < 3}>Send request</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** FR-10.9: Admins maintain the calendar; changing a past holiday recalculates that day automatically. */
function Holidays({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const [year, setYear] = useState(new Date().getFullYear());
  const q = useQuery({ queryKey: ['org', slug, 'attendance', 'holidays', year], queryFn: () => unwrap(api.o[':slug'].attendance.holidays.$get({ param: { slug }, query: { year: String(year) } })) });
  const [f, setF] = useState({ date: '', name: '' });
  const done = () => void qc.invalidateQueries({ queryKey: ['org', slug, 'attendance'] });
  const add = useMutation({ mutationFn: () => unwrap(api.o[':slug'].attendance.holidays.$post({ param: { slug }, json: f })), onSuccess: () => { setF({ date: '', name: '' }); done(); } });
  const del = useMutation({ mutationFn: (id: string) => unwrap(api.o[':slug'].attendance.holidays[':id'].$delete({ param: { slug, id } })), onSuccess: done });
  const fe = fieldErrors(add.error);
  const list = useMemo(() => q.data?.holidays ?? [], [q.data]);
  return (
    <Card>
      <CardHeader title="Holidays" description="Days off for the whole organization."
        action={<Select aria-label="Year" className="w-auto! h-8 text-[13px]" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[-1, 0, 1].map((d) => <option key={d} value={new Date().getFullYear() + d}>{new Date().getFullYear() + d}</option>)}</Select>} />
      {!list.length ? <p className="px-5 pb-4 text-[13px] text-faint">No holidays in {year}.</p> : (
        <ul className="divide-y divide-border border-t border-border">
          {list.map((h) => (
            <li key={h.id} className="flex items-center gap-3 px-5 py-2.5 text-[13px]">
              <span className="w-36 text-muted">{label(h.date)}</span><span className="flex-1">{h.name}</span>
              {q.data?.canEdit && <button className="p-1.5 rounded-md text-faint hover:text-danger cursor-pointer" aria-label={`Remove ${h.name}`} onClick={() => del.mutate(h.id)}><Trash2 className="size-4" /></button>}
            </li>
          ))}
        </ul>
      )}
      {q.data?.canEdit && (
        <form className="flex flex-wrap items-start gap-2 px-5 py-3.5 border-t border-border" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <Input type="date" aria-label="Holiday date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} className="w-auto! h-8 text-[13px]" invalid={!!fe.date} />
          <Input aria-label="Holiday name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Eid ul-Fitr" maxLength={80} className="flex-1 min-w-40 h-8 text-[13px]" invalid={!!fe.name} />
          <Button size="sm" type="submit" loading={add.isPending} disabled={!f.date || f.name.trim().length < 2}><Plus className="size-4" />Add</Button>
          {add.isError && <p className="w-full text-[12.5px] text-danger flex items-center gap-1"><AlertTriangle className="size-3.5" />{fe.date ?? fe.name ?? errorMessage(add.error)}</p>}
        </form>
      )}
    </Card>
  );
}
