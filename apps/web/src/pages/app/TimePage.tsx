// Module 5 — weekly timesheet (FR-5.10), corrections (FR-5.9), forgotten-time requests (FR-5.8) and approvals.
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Clock, Pencil, Plus, Trash2 } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { atLeast } from '@muster/shared/client';
import { Dialog } from '../../components/overlays';
import { hm } from '../../components/timer';
import { Badge, Button, Card, CardHeader, cx, EmptyState, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { zonedInstant } from '../../lib/tz';
import { api, ApiError, errorMessage, unwrap } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { membersQuery, myTasksQuery, orgQuery } from '../../lib/queries';
import { useShell } from './AppShell';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STATUS_TONE = { open: 'neutral', submitted: 'accent', approved: 'success', rejected: 'danger', pending: 'warning' } as const;
const END_REASON: Record<string, string> = {
  pause: 'Paused', stop: 'Stopped', switch_task: 'Switched task', checkin_missed: 'No answer to check-in', disconnect: 'Disconnected',
  max_hours: 'Hit the daily cap', day_end: 'Day ended', supervisor: 'Stopped by supervisor',
};

const addDays = (isoDate: string, n: number) => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const fieldsOf = (e: unknown): Record<string, string> => (e instanceof ApiError ? (e.fields ?? {}) : {});
const textarea = 'w-full rounded-lg bg-surface-1 border border-border-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft resize-y';

export default function TimePage() {
  const { org } = useShell();
  const slug = org.slug;
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'approvals' ? 'approvals' : 'week';
  const me = useQuery(orgQuery(slug)).data?.membership.id;
  const isReviewer = atLeast(org.role, 'supervisor');
  const approvals = useQuery({
    queryKey: ['org', slug, 'time', 'approvals'],
    queryFn: () => unwrap(api.o[':slug'].time.approvals.$get({ param: { slug } })),
    enabled: isReviewer,
  });
  const waiting = (approvals.data?.requests.length ?? 0) + (approvals.data?.timesheets.length ?? 0);
  const set = (patch: Record<string, string | null>) => setParams((p) => {
    const n = new URLSearchParams(p);
    for (const [k, v] of Object.entries(patch)) if (v) n.set(k, v); else n.delete(k);
    return n;
  }, { replace: true });

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end gap-4">
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Time</h1>
          <p className="text-[13px] text-muted mt-1">Your week from the timers, requests for time you forgot to track, and weekly sign-off.</p>
        </div>
        {isReviewer && (
          <div className="flex gap-1 p-1 rounded-lg bg-surface-2 border border-border" role="tablist">
            {(['week', 'approvals'] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => set({ tab: t === 'week' ? null : t })}
                className={cx('h-8 px-3 rounded-md text-[13px] cursor-pointer', tab === t ? 'bg-surface-3 text-text font-medium' : 'text-muted hover:text-text')}>
                {t === 'week' ? 'Timesheet' : 'Approvals'}{t === 'approvals' && waiting > 0 && <span className="ml-1.5 text-accent-text">{waiting}</span>}
              </button>
            ))}
          </div>
        )}
      </header>
      {tab === 'approvals' && isReviewer
        ? <Approvals slug={slug} data={approvals.data} pending={approvals.isPending} onReview={(memberId, week) => set({ tab: null, member: memberId, week })} />
        : me && <Week slug={slug} me={me} role={org.role} memberId={params.get('member') ?? me} week={params.get('week')}
            onMember={(m) => set({ member: m === me ? null : m })} onWeek={(w) => set({ week: w })} />}
    </div>
  );
}

function Week({ slug, me, role, memberId, week, onMember, onWeek }: {
  slug: string; me: string; role: Parameters<typeof atLeast>[0]; memberId: string; week: string | null;
  onMember: (id: string) => void; onWeek: (w: string | null) => void;
}) {
  const qc = useQueryClient();
  const mine = memberId === me;
  const members = useQuery({ ...membersQuery(slug), enabled: atLeast(role, 'supervisor') }).data?.members ?? [];
  const people = members.filter((m) => m.inScope);
  const sheet = useQuery({
    queryKey: ['org', slug, 'time', 'sheet', memberId, week],
    queryFn: () => unwrap(api.o[':slug'].time.timesheet.$get({ param: { slug }, query: { ...(week ? { week } : {}), ...(mine ? {} : { memberId }) } })),
    placeholderData: (prev) => prev,
  });
  const w = sheet.data?.week;
  const entries = useQuery({
    queryKey: ['org', slug, 'time', 'entries', memberId, w],
    enabled: !!w,
    queryFn: () => unwrap(api.o[':slug'].time.entries.$get({ param: { slug }, query: {
      from: zonedInstant(w!, '00:00', sheet.data!.timezone).toISOString(), to: zonedInstant(addDays(w!, 7), '00:00', sheet.data!.timezone).toISOString(), ...(mine ? {} : { memberId }),
    } })),
  });
  const refresh = () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'org' && q.queryKey[1] === slug && (q.queryKey[2] === 'time' || q.queryKey[2] === 'task' || q.queryKey[2] === 'project') });
  const submit = useMutation({ mutationFn: () => unwrap(api.o[':slug'].time.timesheet.submit.$post({ param: { slug }, json: { week: w! } })), onSuccess: refresh });
  const decide = useMutation({
    mutationFn: (v: { approve: boolean; note?: string }) => unwrap(api.o[':slug'].time.timesheet.decide.$post({ param: { slug }, json: { memberId, week: w!, ...v } })),
    onSuccess: () => { setRejecting(false); void refresh(); },
  });
  const reopen = useMutation({
    mutationFn: (reason: string) => unwrap(api.o[':slug'].time.timesheet.reopen.$post({ param: { slug }, json: { memberId, week: w!, reason } })),
    onSuccess: () => { setReopening(false); void refresh(); },
  });
  const [rejecting, setRejecting] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [editing, setEditing] = useState<{ id: string; startedAt: string; endedAt: string; mode: 'edit' | 'delete' } | null>(null);
  const [requesting, setRequesting] = useState(false);

  const s = sheet.data;
  const locked = s?.status === 'approved';
  const canReview = !!s?.canReview && atLeast(role, 'supervisor');
  const error = submit.error ?? decide.error ?? reopen.error;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button variant="secondary" size="sm" aria-label="Previous week" disabled={!w} onClick={() => onWeek(addDays(w!, -7))}><ChevronLeft className="size-4" /></Button>
          <Button variant="secondary" size="sm" onClick={() => onWeek(null)}>This week</Button>
          <Button variant="secondary" size="sm" aria-label="Next week" disabled={!w} onClick={() => onWeek(addDays(w!, 7))}><ChevronRight className="size-4" /></Button>
        </div>
        <span className="text-[13.5px] font-medium ml-1">{w ? `${formatDate(`${w}T12:00:00`)} – ${formatDate(`${addDays(w, 6)}T12:00:00`)}` : '…'}</span>
        {s && <Badge tone={STATUS_TONE[s.status]} className="capitalize">{s.status}</Badge>}
        <span className="flex-1" />
        {people.length > 0 && (
          <Select aria-label="Whose time" className="w-auto! h-8 text-[13px]" value={memberId} onChange={(e) => onMember(e.target.value)}>
            <option value={me}>My time</option>
            {people.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
          </Select>
        )}
      </div>

      {error && <Notice tone="danger">{errorMessage(error)}</Notice>}
      {s?.status === 'rejected' && s.reviewNote && <Notice tone="warning">Sent back: {s.reviewNote}</Notice>}

      <Card>
        {sheet.isPending ? <div className="py-12 grid place-items-center"><Spinner /></div>
          : sheet.isError ? <div className="p-5"><Notice tone="danger">{errorMessage(sheet.error)}</Notice></div>
          : s && (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px] tabular-nums whitespace-nowrap">
                <thead>
                  <tr className="text-faint text-[11.5px] uppercase tracking-wider border-b border-border">
                    <th className="text-left font-medium px-5 py-2.5">Task</th>
                    {DAYS.map((d, i) => <th key={d} className="font-medium px-2 py-2.5 text-right w-16">{d}<span className="block normal-case tracking-normal text-[11px]">{w && new Date(`${addDays(w, i)}T12:00:00`).getDate()}</span></th>)}
                    <th className="font-medium px-5 py-2.5 text-right w-20">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {s.tasks.length === 0 && <tr><td colSpan={9} className="px-5 py-10 text-center text-muted">No time recorded this week.</td></tr>}
                  {s.tasks.map((t) => (
                    <tr key={t.taskId}>
                      <td className="px-5 py-2.5 max-w-0 w-full truncate"><span className="font-mono text-[12px] text-muted mr-2">{t.label}</span>{t.title}</td>
                      {t.days.map((d, i) => <td key={i} className={cx('px-2 py-2.5 text-right', d ? 'text-text' : 'text-faint')}>{d ? hm(d) : '–'}</td>)}
                      <td className="px-5 py-2.5 text-right font-medium">{hm(t.total)}</td>
                    </tr>
                  ))}
                </tbody>
                {s.tasks.length > 0 && (
                  <tfoot>
                    <tr className="border-t border-border-strong font-medium">
                      <td className="px-5 py-2.5 text-muted">Total</td>
                      {s.days.map((d, i) => <td key={i} className="px-2 py-2.5 text-right">{d ? hm(d) : '–'}</td>)}
                      <td className="px-5 py-2.5 text-right text-accent-text">{hm(s.total)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        {s && (
          <div className="flex flex-wrap items-center gap-2 px-5 py-3 border-t border-border">
            <p className="text-[12px] text-faint flex-1">Days follow {s.timezone}. Time counts on the day it started.</p>
            {mine && (s.status === 'open' || s.status === 'rejected') && <Button size="sm" loading={submit.isPending} onClick={() => submit.mutate()}>Submit week</Button>}
            {canReview && s.status === 'submitted' && (
              <>
                <Button size="sm" variant="secondary" onClick={() => setRejecting(true)}>Send back</Button>
                <Button size="sm" loading={decide.isPending} onClick={() => decide.mutate({ approve: true })}>Approve week</Button>
              </>
            )}
            {locked && atLeast(role, 'admin') && <Button size="sm" variant="secondary" onClick={() => setReopening(true)}>Reopen week</Button>}
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Entries" description={mine ? 'Each start → stop of your timer, plus approved requests.' : 'Correct a mistake with a reason; it is recorded in the audit log.'}
          action={mine && <Button size="sm" variant="secondary" onClick={() => setRequesting(true)}><Plus className="size-4" />Request time</Button>} />
        {entries.isPending ? <div className="py-8 grid place-items-center"><Spinner /></div>
          : !entries.data?.entries.length ? <EmptyState icon={<Clock className="size-5" />} title="No entries">Start a timer from My tasks or a task’s panel.</EmptyState>
          : (
            <ul className="divide-y divide-border">
              {entries.data.entries.map((e) => (
                <li key={e.id} className="flex items-center gap-3 px-5 py-2.5 text-[13px]">
                  <span className="w-24 text-muted shrink-0">{new Date(e.startedAt as unknown as string).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}</span>
                  <span className="w-36 tabular-nums shrink-0 whitespace-nowrap">{timeOf(e.startedAt as unknown as string)} – {e.endedAt ? timeOf(e.endedAt as unknown as string) : <span className="text-success">now</span>}</span>
                  <span className="min-w-0 flex-1 truncate"><span className="font-mono text-[12px] text-muted mr-2">{e.projectKey}-{e.number}</span>{e.title}</span>
                  {e.source === 'manual' && <Badge tone="accent">Requested</Badge>}
                  {e.endReason && e.endReason !== 'pause' && e.endReason !== 'stop' && <span className="hidden md:inline text-[12px] text-faint">{END_REASON[e.endReason]}</span>}
                  <span className="w-16 text-right tabular-nums font-medium">{e.durationSeconds != null ? hm(e.durationSeconds) : '…'}</span>
                  {canReview && !locked && e.endedAt && (
                    <span className="flex gap-0.5">
                      <Button variant="ghost" size="sm" className="px-2" aria-label="Correct entry" onClick={() => setEditing({ id: e.id, startedAt: e.startedAt as unknown as string, endedAt: e.endedAt as unknown as string, mode: 'edit' })}><Pencil className="size-3.5" /></Button>
                      <Button variant="ghost" size="sm" className="px-2" aria-label="Remove entry" onClick={() => setEditing({ id: e.id, startedAt: e.startedAt as unknown as string, endedAt: e.endedAt as unknown as string, mode: 'delete' })}><Trash2 className="size-3.5" /></Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
      </Card>

      {mine && <MyRequests slug={slug} />}

      <ReasonDialog open={rejecting} title="Send this week back" label="What needs fixing?" button="Send back" busy={decide.isPending}
        onClose={() => setRejecting(false)} onSubmit={(note) => decide.mutate({ approve: false, note })} />
      <ReasonDialog open={reopening} title="Reopen an approved week" label="Reason" button="Reopen" busy={reopen.isPending}
        onClose={() => setReopening(false)} onSubmit={(r) => reopen.mutate(r)} />
      {editing && <EditEntryDialog slug={slug} entry={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void refresh(); }} />}
      {requesting && <RequestDialog slug={slug} onClose={() => setRequesting(false)} onDone={() => { setRequesting(false); void refresh(); }} />}
    </div>
  );
}

function ReasonDialog({ open, title, label, button, busy, onClose, onSubmit }: {
  open: boolean; title: string; label: string; button: string; busy: boolean; onClose: () => void; onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState('');
  useEffect(() => { if (open) setText(''); }, [open]);
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSubmit(text.trim()); }}>
        <Field label={label} htmlFor="rd-text"><textarea id="rd-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} className={textarea} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
          <Button type="submit" loading={busy} disabled={text.trim().length < 3}>{button}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function EditEntryDialog({ slug, entry, onClose, onDone }: {
  slug: string; entry: { id: string; startedAt: string; endedAt: string; mode: 'edit' | 'delete' }; onClose: () => void; onDone: () => void;
}) {
  const [start, setStart] = useState(toLocalInput(entry.startedAt));
  const [end, setEnd] = useState(toLocalInput(entry.endedAt));
  const [reason, setReason] = useState('');
  const run = useMutation({
    mutationFn: async (): Promise<unknown> => entry.mode === 'delete'
      ? unwrap(api.o[':slug'].time.entries[':id'].$delete({ param: { slug, id: entry.id }, json: { reason } }))
      : unwrap(api.o[':slug'].time.entries[':id'].$patch({ param: { slug, id: entry.id }, json: { startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString(), reason } })),
    onSuccess: onDone,
  });
  const f = fieldsOf(run.error);
  const submit = (e: FormEvent) => { e.preventDefault(); run.mutate(); };
  return (
    <Dialog open onClose={onClose} title={entry.mode === 'delete' ? 'Remove this entry' : 'Correct this entry'}
      description="The person’s totals update right away. Your reason is kept in the audit log.">
      <form className="space-y-4" onSubmit={submit}>
        {entry.mode === 'edit' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Started" htmlFor="ee-s" error={f.startedAt}><Input id="ee-s" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
            <Field label="Ended" htmlFor="ee-e" error={f.endedAt}><Input id="ee-e" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          </div>
        )}
        <Field label="Reason" htmlFor="ee-r" error={f.reason}>
          <textarea id="ee-r" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={textarea} data-autofocus />
        </Field>
        {run.isError && !Object.keys(f).length && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
          <Button type="submit" variant={entry.mode === 'delete' ? 'danger' : 'primary'} loading={run.isPending} disabled={reason.trim().length < 3}>
            {entry.mode === 'delete' ? 'Remove' : 'Save correction'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RequestDialog({ slug, onClose, onDone }: { slug: string; onClose: () => void; onDone: () => void }) {
  const tasks = useQuery(myTasksQuery(slug)).data?.tasks ?? [];
  const today = toLocalInput(new Date().toISOString()).slice(0, 10);
  const [f, setF] = useState({ taskId: '', date: today, from: '09:00', to: '10:00', reason: '' });
  const run = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].time.requests.$post({ param: { slug }, json: {
      taskId: f.taskId, start: new Date(`${f.date}T${f.from}`).toISOString(), end: new Date(`${f.date}T${f.to}`).toISOString(), reason: f.reason,
    } })),
    onSuccess: onDone,
  });
  const fe = fieldsOf(run.error);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Dialog open onClose={onClose} title="Request time" description="For work you did without a timer. Your supervisor approves it before it counts.">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
        <Field label="Task" htmlFor="rq-task" error={fe.taskId}>
          <Select id="rq-task" value={f.taskId} onChange={set('taskId')}>
            <option value="">Choose a task…</option>
            {tasks.map((t) => <option key={t.id} value={t.id}>{t.projectKey}-{t.number} · {t.title}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Date" htmlFor="rq-date" error={fe.start}><Input id="rq-date" type="date" max={today} value={f.date} onChange={set('date')} /></Field>
          <Field label="From" htmlFor="rq-from"><Input id="rq-from" type="time" value={f.from} onChange={set('from')} /></Field>
          <Field label="To" htmlFor="rq-to" error={fe.end}><Input id="rq-to" type="time" value={f.to} onChange={set('to')} /></Field>
        </div>
        <Field label="Why was it not tracked?" htmlFor="rq-reason" error={fe.reason}>
          <textarea id="rq-reason" rows={2} value={f.reason} onChange={set('reason')} className={textarea} />
        </Field>
        {run.isError && !Object.keys(fe).length && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
          <Button type="submit" loading={run.isPending} disabled={!f.taskId || f.reason.trim().length < 3}>Send request</Button>
        </div>
      </form>
    </Dialog>
  );
}

function MyRequests({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['org', slug, 'time', 'requests'], queryFn: () => unwrap(api.o[':slug'].time.requests.$get({ param: { slug } })) });
  const withdraw = useMutation({
    mutationFn: (id: string) => unwrap(api.o[':slug'].time.requests[':id'].$delete({ param: { slug, id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['org', slug, 'time', 'requests'] }),
  });
  if (!q.data?.requests.length) return null;
  return (
    <Card>
      <CardHeader title="My time requests" />
      <ul className="divide-y divide-border">
        {q.data.requests.map((r) => (
          <li key={r.id} className="flex items-center gap-3 px-5 py-2.5 text-[13px]">
            <Badge tone={STATUS_TONE[r.status]} className="capitalize w-20 justify-center">{r.status}</Badge>
            <span className="w-52 shrink-0 tabular-nums text-muted whitespace-nowrap">{formatDate(r.requestedStart as unknown as string)}, {timeOf(r.requestedStart as unknown as string)}–{timeOf(r.requestedEnd as unknown as string)}</span>
            <span className="min-w-0 flex-1 truncate"><span className="font-mono text-[12px] text-muted mr-2">{r.kind === 'task_time' ? `${r.projectKey}-${r.number}` : 'Workday fix'}</span>{r.reviewNote ? <span className="text-danger">{r.reviewNote}</span> : r.reason}</span>
            {r.status === 'pending' && <Button variant="ghost" size="sm" loading={withdraw.isPending && withdraw.variables === r.id} onClick={() => withdraw.mutate(r.id)}>Withdraw</Button>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

type ApprovalsData = Awaited<ReturnType<typeof fetchApprovals>>;
const fetchApprovals = (slug: string) => unwrap(api.o[':slug'].time.approvals.$get({ param: { slug } }));

function Approvals({ slug, data, pending, onReview }: { slug: string; data: ApprovalsData | undefined; pending: boolean; onReview: (memberId: string, week: string) => void }) {
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: (v: { id: string; approve: boolean; note?: string }) =>
      unwrap(api.o[':slug'].time.requests[':id'].decide.$post({ param: { slug, id: v.id }, json: { approve: v.approve, note: v.note } })),
    onSuccess: () => { setRejecting(null); void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'org' && q.queryKey[1] === slug && q.queryKey[2] === 'time' }); },
  });
  if (pending) return <div className="py-16 grid place-items-center"><Spinner /></div>;
  const reqs = data?.requests ?? [], sheets = data?.timesheets ?? [];
  return (
    <div className="space-y-5">
      {decide.isError && <Notice tone="danger">{errorMessage(decide.error)}</Notice>}
      <Card>
        <CardHeader title="Time requests" description="Approving adds the time to the person’s week (or, for a workday fix, sets that day’s clock-in and clock-out). Overlaps with recorded time are refused." />
        {!reqs.length ? <EmptyState icon={<Clock className="size-5" />} title="No requests waiting" /> : (
          <ul className="divide-y divide-border">
            {reqs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-[13px]">
                <span className="font-medium w-36 truncate">{r.memberName}</span>
                <span className="tabular-nums text-muted w-44">{formatDate(r.requestedStart as unknown as string)}, {timeOf(r.requestedStart as unknown as string)}–{timeOf(r.requestedEnd as unknown as string)}</span>
                <span className="min-w-0 flex-1"><span className="font-mono text-[12px] text-muted mr-2">{r.kind === 'task_time' ? `${r.projectKey}-${r.number}` : 'Workday fix'}</span><span className="text-text/85">{r.reason}</span></span>
                <span className="flex gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => setRejecting(r.id)}>Reject</Button>
                  <Button size="sm" loading={decide.isPending && decide.variables?.id === r.id && decide.variables.approve} onClick={() => decide.mutate({ id: r.id, approve: true })}>Approve</Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Submitted weeks" />
        {!sheets.length ? <EmptyState icon={<Clock className="size-5" />} title="No weeks waiting" /> : (
          <ul className="divide-y divide-border">
            {sheets.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-5 py-3 text-[13px]">
                <span className="font-medium flex-1 truncate">{s.memberName}</span>
                <span className="text-muted">Week of {formatDate(`${s.week}T12:00:00`)}</span>
                <Button size="sm" variant="secondary" onClick={() => onReview(s.memberId, s.week)}>Review</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ReasonDialog open={!!rejecting} title="Reject this request" label="Why?" button="Reject" busy={decide.isPending}
        onClose={() => setRejecting(null)} onSubmit={(note) => decide.mutate({ id: rejecting!, approve: false, note })} />
    </div>
  );
}
