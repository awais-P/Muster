// Module 6 — bug report (BTR) pieces shared by the task panel, task rows and the Bugs page.
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bug as BugIcon, ExternalLink } from 'lucide-react';
import { Link } from 'react-router';
import {
  BUG_CLOSE_REASON_LABEL, BUG_CLOSE_REASONS, BUG_SEVERITIES, BUG_STATUS_LABEL, bugKey, type BugCloseReason, type BugSeverity, type BugStatus,
} from '@muster/shared/client';
import { api, ApiError, errorMessage, unwrap } from '../lib/api';
import { relativeTime } from '../lib/format';
import { membersQuery } from '../lib/queries';
import { Dialog } from './overlays';
import { Badge, Button, cx, Field, Input, Notice, Select, Spinner } from './ui';

const SEVERITY_TONE: Record<BugSeverity, string> = {
  critical: 'text-danger bg-danger-soft border-danger/30',
  high: 'text-warning bg-warning-soft border-warning/30',
  medium: 'text-accent-text bg-accent-soft border-accent/25',
  low: 'text-muted bg-surface-3 border-border-strong',
};
const SEVERITY_LABEL: Record<BugSeverity, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const STATUS_TONE: Record<BugStatus, 'danger' | 'accent' | 'warning' | 'success' | 'neutral'> = {
  open: 'danger', in_progress: 'accent', fixed: 'warning', verified: 'success', reopened: 'danger', closed: 'neutral',
};

export function SeverityBadge({ s }: { s: BugSeverity }) {
  return <span className={cx('inline-flex items-center h-5.5 px-1.5 rounded-md border text-[11.5px] font-medium', SEVERITY_TONE[s])}>{SEVERITY_LABEL[s]}</span>;
}
export const BugStatusBadge = ({ s }: { s: BugStatus }) => <Badge tone={STATUS_TONE[s]}>{BUG_STATUS_LABEL[s]}</Badge>;

/** Open-bug count for task rows (FR-6.7); renders nothing at zero. */
export function BugCount({ n }: { n: number }) {
  if (!n) return null;
  return (
    <span title={`${n} open bug${n === 1 ? '' : 's'}`} className="inline-flex items-center gap-0.5 h-5.5 px-1.5 rounded-md border border-danger/30 bg-danger-soft text-danger text-[11.5px] font-medium tabular-nums">
      <BugIcon className="size-3" aria-hidden />{n}<span className="sr-only"> open bugs</span>
    </span>
  );
}

const textarea = 'w-full rounded-lg bg-surface-1 border border-border-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft resize-y';
const fieldsOf = (e: unknown): Record<string, string> => (e instanceof ApiError ? (e.fields ?? {}) : {});
/** Bug changes affect task rows (counts), the task panel (list, stage) and the Bugs page. */
const invalidate = (qc: ReturnType<typeof useQueryClient>, slug: string) =>
  qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'org' && q.queryKey[1] === slug && ['bugs', 'bug', 'task', 'project', 'my-tasks'].includes(String(q.queryKey[2])) });

/** FR-6.1 — raise a bug on a task. The fixer defaults to the task's developer; supervisors may choose. */
export function RaiseBugDialog({ slug, taskId, canAssign, onClose }: { slug: string; taskId: string; canAssign: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const members = useQuery({ ...membersQuery(slug), enabled: canAssign }).data?.members ?? [];
  const [f, setF] = useState({ title: '', steps: '', severity: 'medium' as BugSeverity, assignedTo: '' });
  const run = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].bugs.$post({ param: { slug }, json: {
      taskId, title: f.title, steps: f.steps || null, severity: f.severity, ...(canAssign && f.assignedTo ? { assignedTo: f.assignedTo } : {}),
    } })),
    onSuccess: () => { void invalidate(qc, slug); onClose(); },
  });
  const fe = fieldsOf(run.error);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Dialog open onClose={onClose} title="Report a bug" description="It is numbered BTR-… and linked to this task. The stage it was found in is recorded automatically." width={520}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
        <Field label="What is wrong?" htmlFor="rb-title" error={fe.title}><Input id="rb-title" value={f.title} onChange={set('title')} placeholder="Total is wrong after adding a discount" /></Field>
        <Field label="Steps to reproduce" htmlFor="rb-steps" error={fe.steps}>
          <textarea id="rb-steps" rows={4} value={f.steps} onChange={set('steps')} className={textarea} placeholder={'1. Open an invoice\n2. Add a 10% discount\n3. Total shows the old amount'} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Severity" htmlFor="rb-sev">
            <Select id="rb-sev" value={f.severity} onChange={set('severity')}>{BUG_SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_LABEL[s]}</option>)}</Select>
          </Field>
          {canAssign && (
            <Field label="Fixer" htmlFor="rb-fix" error={fe.assignedTo}>
              <Select id="rb-fix" value={f.assignedTo} onChange={set('assignedTo')}>
                <option value="">Task’s developer</option>
                {members.filter((m) => m.status === 'active').map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
              </Select>
            </Field>
          )}
        </div>
        {run.isError && !Object.keys(fe).length && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
          <Button type="submit" loading={run.isPending} disabled={f.title.trim().length < 3}>Report bug</Button>
        </div>
      </form>
    </Dialog>
  );
}

type Mode = null | 'reopen' | 'close' | 'dispute';

/** One bug: details, lifecycle buttons (as the server allows), fixer and attribution. */
export function BugDialog({ slug, bugId, onClose, showTaskLink }: { slug: string; bugId: string; onClose: () => void; showTaskLink?: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['org', slug, 'bug', bugId], queryFn: () => unwrap(api.o[':slug'].bugs[':id'].$get({ param: { slug, id: bugId } })) });
  const members = useQuery(membersQuery(slug)).data?.members ?? [];
  const name = (id: string | null) => (id ? members.find((m) => m.id === id)?.fullName ?? 'Former member' : '—');
  const [mode, setMode] = useState<Mode>(null);
  const [text, setText] = useState('');
  const [reason, setReason] = useState<BugCloseReason>('fixed');
  const [dupOf, setDupOf] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const done = (msg?: string) => { setMode(null); setText(''); setNotice(msg ?? null); void invalidate(qc, slug); };

  const B = api.o[':slug'].bugs[':id'];
  const param = { slug, id: bugId };
  const step = useMutation({
    mutationFn: (a: 'start' | 'fix' | 'verify') => unwrap(a === 'start' ? B.start.$post({ param }) : a === 'fix' ? B.fix.$post({ param }) : B.verify.$post({ param })),
    onSuccess: (r) => done(r.taskMoved ? 'All bugs on this task are resolved, so it moved on to its next stage.' : undefined),
  });
  const reopen = useMutation({ mutationFn: () => unwrap(B.reopen.$post({ param, json: { reason: text } })), onSuccess: () => done() });
  const close = useMutation({
    mutationFn: () => unwrap(B.close.$post({ param, json: { reason, ...(reason === 'duplicate' ? { duplicateOfNumber: Number(dupOf.replace(/\D/g, '')) || undefined } : {}), ...(text ? { note: text } : {}) } })),
    onSuccess: (r) => done(r.taskMoved ? 'All bugs on this task are resolved, so it moved on to its next stage.' : undefined),
  });
  const dispute = useMutation({ mutationFn: () => unwrap(B.dispute.$post({ param, json: { note: text } })), onSuccess: () => done() });
  const assign = useMutation({ mutationFn: (assignedTo: string | null) => unwrap(B.$patch({ param, json: { assignedTo } })), onSuccess: () => done() });
  const attribute = useMutation({
    mutationFn: (v: { responsibleId: string | null; attribution: 'pending' | 'confirmed' | 'none' }) => unwrap(B.attribution.$put({ param, json: v })),
    onSuccess: () => done(),
  });
  const error = [step, reopen, close, dispute, assign, attribute].find((m) => m.isError)?.error;

  const d = q.data;
  return (
    <Dialog open onClose={onClose} title={d ? `${bugKey(d.bug.number)} · ${d.bug.title}` : 'Bug'} width={600}>
      {!d ? <div className="py-10 grid place-items-center">{q.isError ? <Notice tone="danger">{errorMessage(q.error)}</Notice> : <Spinner />}</div> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <BugStatusBadge s={d.bug.status} />
            <SeverityBadge s={d.bug.severity} />
            {d.bug.closeReason && <Badge>{BUG_CLOSE_REASON_LABEL[d.bug.closeReason]}{d.duplicateOf ? ` of ${bugKey(d.duplicateOf.number)}` : ''}</Badge>}
            {d.bug.reopenCount > 0 && <Badge tone="warning">Reopened {d.bug.reopenCount}×</Badge>}
            <span className="flex-1" />
            {showTaskLink && (
              <Link to={`/o/${slug}/p/${d.task.projectKey}?task=${d.task.id}`} onClick={onClose} className="inline-flex items-center gap-1 text-[12.5px] text-accent-text hover:underline">
                {d.task.projectKey}-{d.task.number}<ExternalLink className="size-3.5" />
              </Link>
            )}
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[13px]">
            <Info label="Reported by">{name(d.bug.raisedBy)} · {relativeTime(d.bug.createdAt as unknown as string)}</Info>
            <Info label="Found in">{d.foundIn?.name ?? '—'}</Info>
            <Info label="Fixer">
              {d.can.assign ? (
                <Select aria-label="Fixer" className="h-8 text-[13px]" value={d.bug.assignedTo ?? ''} disabled={assign.isPending} onChange={(e) => assign.mutate(e.target.value || null)}>
                  <option value="">Unassigned</option>
                  {members.filter((m) => m.status === 'active' || m.id === d.bug.assignedTo).map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
                </Select>
              ) : name(d.bug.assignedTo)}
            </Info>
            <Info label="Task">{d.task.projectKey}-{d.task.number} · {d.task.title}</Info>
          </dl>

          {(d.bug.steps || d.bug.description) && (
            <div className="rounded-lg bg-surface-2 border border-border px-3.5 py-3 text-[13px] whitespace-pre-wrap">{d.bug.steps}{d.bug.steps && d.bug.description ? '\n\n' : ''}{d.bug.description}</div>
          )}

          {notice && <Notice tone="success">{notice}</Notice>}
          {error && <Notice tone="danger">{errorMessage(error)}</Notice>}

          {mode === null && (
            <div className="flex flex-wrap gap-2">
              {d.can.start && <Button size="sm" variant="secondary" loading={step.isPending && step.variables === 'start'} onClick={() => step.mutate('start')}>Start fixing</Button>}
              {d.can.fix && <Button size="sm" loading={step.isPending && step.variables === 'fix'} onClick={() => step.mutate('fix')}>Mark fixed</Button>}
              {d.can.verify && <Button size="sm" loading={step.isPending && step.variables === 'verify'} onClick={() => step.mutate('verify')}>Verify fix</Button>}
              {d.can.reopen && <Button size="sm" variant="secondary" onClick={() => setMode('reopen')}>Reopen</Button>}
              {d.can.close && <Button size="sm" variant="ghost" onClick={() => setMode('close')}>Close…</Button>}
            </div>
          )}
          {mode === 'reopen' && (
            <Inline title="What is still wrong?" busy={reopen.isPending} ok={text.trim().length >= 3} button="Reopen" onCancel={() => setMode(null)} onSubmit={() => reopen.mutate()}>
              <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} className={textarea} aria-label="Reason" />
            </Inline>
          )}
          {mode === 'close' && (
            <Inline title="Close this bug" busy={close.isPending} ok={reason !== 'duplicate' || !!dupOf.trim()} button="Close bug" onCancel={() => setMode(null)} onSubmit={() => close.mutate()}>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Reason" htmlFor="cb-r"><Select id="cb-r" value={reason} onChange={(e) => setReason(e.target.value as BugCloseReason)}>{BUG_CLOSE_REASONS.map((r) => <option key={r} value={r}>{BUG_CLOSE_REASON_LABEL[r]}</option>)}</Select></Field>
                {reason === 'duplicate' && <Field label="Duplicate of" htmlFor="cb-d" error={fieldsOf(close.error).duplicateOfNumber}><Input id="cb-d" value={dupOf} onChange={(e) => setDupOf(e.target.value)} placeholder="BTR-12" /></Field>}
              </div>
              <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} className={textarea} placeholder="Note (optional)" aria-label="Note" />
            </Inline>
          )}

          <Attribution d={d} name={name} members={members} onSet={(v) => attribute.mutate(v)} busy={attribute.isPending}
            onDispute={() => setMode('dispute')} />
          {mode === 'dispute' && (
            <Inline title="Why is this not from your work?" busy={dispute.isPending} ok={text.trim().length >= 3} button="Send dispute" onCancel={() => setMode(null)} onSubmit={() => dispute.mutate()}>
              <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} className={textarea} aria-label="Dispute" />
            </Inline>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-[11.5px] uppercase tracking-wider text-faint mb-0.5">{label}</dt><dd className="min-w-0 truncate">{children}</dd></div>;
}

function Inline({ title, children, busy, ok, button, onCancel, onSubmit }: { title: string; children: ReactNode; busy: boolean; ok: boolean; button: string; onCancel: () => void; onSubmit: () => void }) {
  return (
    <form className="rounded-lg border border-border-strong p-3.5 space-y-3" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <p className="text-[13px] font-medium">{title}</p>
      {children}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" loading={busy} disabled={!ok}>{button}</Button>
      </div>
    </form>
  );
}

type Detail = { bug: { responsibleId: string | null; attribution: 'pending' | 'confirmed' | 'disputed' | 'none'; attributionNote: string | null }; can: { attribute: boolean; dispute: boolean } };
const ATTR_LABEL = { pending: 'Awaiting confirmation', confirmed: 'Confirmed', disputed: 'Disputed', none: 'No one' } as const;

/** FR-6.5 — whose work it came from. Only confirmed attributions count in quality metrics. */
function Attribution({ d, name, members, onSet, busy, onDispute }: {
  d: Detail; name: (id: string | null) => string; members: { id: string; fullName: string; status: string }[];
  onSet: (v: { responsibleId: string | null; attribution: 'pending' | 'confirmed' | 'none' }) => void; busy: boolean; onDispute: () => void;
}) {
  const { bug, can } = d;
  if (!can.attribute && !bug.responsibleId) return null;
  return (
    <section className="rounded-lg border border-border px-3.5 py-3 space-y-2 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11.5px] uppercase tracking-wider text-faint">Came from</span>
        {can.attribute ? (
          <Select aria-label="Whose work it came from" className="h-8 w-auto! text-[13px]" value={bug.responsibleId ?? ''} disabled={busy}
            onChange={(e) => onSet(e.target.value ? { responsibleId: e.target.value, attribution: 'pending' } : { responsibleId: null, attribution: 'none' })}>
            <option value="">Not recorded</option>
            {members.filter((m) => m.status === 'active' || m.id === bug.responsibleId).map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
          </Select>
        ) : <span className="font-medium">{name(bug.responsibleId)}</span>}
        {bug.responsibleId && <Badge tone={bug.attribution === 'confirmed' ? 'success' : bug.attribution === 'disputed' ? 'warning' : 'neutral'}>{ATTR_LABEL[bug.attribution]}</Badge>}
        <span className="flex-1" />
        {can.attribute && bug.responsibleId && bug.attribution !== 'confirmed' && <Button size="sm" variant="secondary" loading={busy} onClick={() => onSet({ responsibleId: bug.responsibleId, attribution: 'confirmed' })}>Confirm</Button>}
        {can.dispute && <Button size="sm" variant="ghost" onClick={onDispute}>Dispute</Button>}
      </div>
      {bug.attributionNote && <p className="text-muted"><span className="text-warning">Dispute:</span> {bug.attributionNote}</p>}
      {can.attribute && <p className="text-[11.5px] text-faint">Only confirmed attributions count in quality reports.</p>}
    </section>
  );
}
