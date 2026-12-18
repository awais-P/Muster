import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Pencil, Plus, Send, Trash2, X } from 'lucide-react';
import { atLeast, PRIORITIES, PRIORITY_LABEL, TASK_STATUS_LABEL, type Priority } from '@muster/shared/client';
import { Avatar, Badge, Button, cx, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { StageChip, taskKey } from '../../components/work';
import { BugDialog, BugStatusBadge, RaiseBugDialog, SeverityBadge } from '../../components/bugs';
import { hm, TimerButton } from '../../components/timer';
import { api, ApiError, errorMessage, unwrap } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { membersQuery, orgQuery, projectQuery, taskQuery, type TaskDetail } from '../../lib/queries';
import { dueFromDateInput } from './ProjectPage';
import { useShell } from './AppShell';
import { TaskActions, Timeline } from './TaskActions';

const dateInput = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-CA') : ''); // yyyy-mm-dd in local time

/** FR-3.8 — task detail as a side panel: fields, assignees per stage, comments. */
export default function TaskPanel({ slug, taskId, onClose }: { slug: string; taskId: string; onClose: () => void }) {
  const q = useQuery(taskQuery(slug, taskId));
  useEffect(() => {
    // Escape closes the panel, but not while a dialog is open on top of it.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label="Task">
      <button className="flex-1 bg-black/50" aria-label="Close task" onClick={onClose} />
      <aside className="w-full max-w-[580px] h-full bg-surface-1 border-l border-border-strong shadow-2xl shadow-black/60 overflow-y-auto">
        {q.isPending ? <div className="h-full grid place-items-center"><Spinner /></div>
          : q.isError ? <div className="p-6"><Notice tone="danger">{errorMessage(q.error)}</Notice></div>
          : <Body key={q.data.task.id} slug={slug} data={q.data} onClose={onClose} />}
      </aside>
    </div>
  );
}

function Body({ slug, data, onClose }: { slug: string; data: TaskDetail; onClose: () => void }) {
  const { task, project, stages, assignments, comments, manageable } = data;
  const { session, org } = useShell();
  const qc = useQueryClient();
  const sections = useQuery(projectQuery(slug, project.key)).data?.sections ?? [];
  const members = useQuery(membersQuery(slug)).data?.members ?? [];
  const me = useQuery(orgQuery(slug)).data?.membership.id;
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.fullName])), [members]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['org', slug] });

  const initial = {
    title: task.title, externalRef: task.externalRef ?? '', sectionId: task.sectionId ?? '', priority: task.priority as Priority,
    due: dateInput(task.dueAt as unknown as string | null), hours: task.estimateMinutes ? String(task.estimateMinutes / 60) : '', description: task.description ?? '',
  };
  const [f, setF] = useState(initial);
  const [base, setBase] = useState(initial);
  const dirty = JSON.stringify(f) !== JSON.stringify(base);
  // A newer version arrived (my save, an assignee change, a teammate): take it unless I am mid-edit.
  const fresh = JSON.stringify(initial);
  useEffect(() => {
    if (fresh === JSON.stringify(base)) return;
    if (!dirty) setF(initial);
    setBase(initial);
  }, [fresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].tasks[':id'].$patch({
      param: { slug, id: task.id },
      json: {
        version: task.version, title: f.title, externalRef: f.externalRef || null, sectionId: f.sectionId || null, priority: f.priority,
        dueAt: dueFromDateInput(f.due), estimateMinutes: f.hours ? Math.round(Number(f.hours) * 60) : null, description: f.description || null,
      },
    })),
    onSuccess: () => void refresh(),
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const current = stages.find((s) => s.id === task.currentStageId);
  const ro = !manageable;
  // My open assignment in the current stage's latest round: the one a timer can run on.
  const here = assignments.filter((a) => a.stageId === task.currentStageId);
  const latest = Math.max(0, ...here.map((a) => a.round));
  const myOpen = task.status === 'done' || task.status === 'cancelled' ? undefined
    : here.find((a) => a.round === latest && a.assigneeId === me && (a.status === 'pending' || a.status === 'in_progress'));

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[12.5px] text-muted">{taskKey(project.key, task.number)}</span>
        <span className="text-faint">·</span>
        <span className="text-[12.5px] text-muted truncate">{project.name}</span>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close"><X className="size-4.5" /></Button>
      </div>

      {ro ? <h2 className="text-xl font-semibold tracking-tight">{task.title}</h2>
        : <Input value={f.title} onChange={set('title')} aria-label="Title" className="text-[17px] font-semibold h-11" />}

      <div className="flex flex-wrap items-center gap-2">
        {current && <StageChip name={current.name} color={current.color} />}
        <Badge>{TASK_STATUS_LABEL[task.status]}</Badge>
        {task.sendBackCount > 0 && <Badge tone="warning">Sent back {task.sendBackCount}×</Badge>}
        {task.trackedSeconds > 0 && <Badge>{hm(task.trackedSeconds)} tracked</Badge>}
        <span className="flex-1" />
        {myOpen && <TimerButton slug={slug} assignmentId={myOpen.id} label />}
      </div>
      <TaskActions slug={slug} data={data} me={me} />

      <div className="grid grid-cols-2 gap-3">
        <Field label="Priority" htmlFor="tp-pri">
          <Select id="tp-pri" value={f.priority} onChange={set('priority')} disabled={ro}>{PRIORITIES.map((x) => <option key={x} value={x}>{PRIORITY_LABEL[x]}</option>)}</Select>
        </Field>
        <Field label="Section" htmlFor="tp-sec">
          <Select id="tp-sec" value={f.sectionId} onChange={set('sectionId')} disabled={ro}>
            <option value="">No section</option>
            {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Due date" htmlFor="tp-due"><Input id="tp-due" type="date" value={f.due} onChange={set('due')} disabled={ro} /></Field>
        <Field label="Estimate (hours)" htmlFor="tp-est"><Input id="tp-est" type="number" min="0.25" step="0.25" value={f.hours} onChange={set('hours')} disabled={ro} /></Field>
        <Field label="CRF # / client reference" htmlFor="tp-ref"><Input id="tp-ref" value={f.externalRef} onChange={set('externalRef')} disabled={ro} /></Field>
      </div>
      <Field label="Description" htmlFor="tp-desc">
        <textarea id="tp-desc" value={f.description} onChange={set('description')} disabled={ro} rows={4}
          placeholder={ro ? 'No description' : 'Details, acceptance criteria, links…'}
          className="w-full rounded-lg bg-surface-1 border border-border-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft resize-y disabled:opacity-70" />
      </Field>
      {save.isError && <Notice tone="danger">{errorMessage(save.error)}</Notice>}
      {!ro && dirty && (
        <div className="flex gap-2 justify-end -mt-2">
          <Button variant="ghost" onClick={() => setF(initial)}>Discard</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>Save changes</Button>
        </div>
      )}

      <section>
        <h3 className="text-[13px] font-semibold text-muted uppercase tracking-wide mb-2">Assignees by stage</h3>
        <ul className="rounded-xl border border-border divide-y divide-border">
          {stages.filter((s) => s.kind !== 'done').map((s) => (
            <StageAssignees key={s.id} slug={slug} taskId={task.id} stage={s} isCurrent={s.id === task.currentStageId}
              assignments={assignments.filter((a) => a.stageId === s.id)} names={names}
              candidates={members.filter((m) => m.status === 'active' && (atLeast(org.role, 'admin') || m.inScope || m.id === me))}
              canEdit={manageable} onSaved={refresh} />
          ))}
        </ul>
      </section>

      <Bugs slug={slug} data={data} names={names} />

      <section>
        <h3 className="text-[13px] font-semibold text-muted uppercase tracking-wide mb-3">Timeline</h3>
        <Timeline data={data} />
      </section>

      <Comments slug={slug} taskId={task.id} comments={comments} myUserId={session.user.id} myMembershipId={me} canModerate={atLeast(org.role, 'admin')} onChange={refresh} />
    </div>
  );
}

function StageAssignees({ slug, taskId, stage, isCurrent, assignments, names, candidates, canEdit, onSaved }: {
  slug: string; taskId: string; stage: TaskDetail['stages'][number]; isCurrent: boolean; assignments: TaskDetail['assignments'];
  names: Map<string, string>; candidates: { id: string; fullName: string }[]; canEdit: boolean; onSaved: () => void;
}) {
  const round = Math.max(1, ...assignments.map((a) => a.round));
  const people = assignments.filter((a) => a.round === round);
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string[]>(people.map((a) => a.assigneeId));
  const [override, setOverride] = useState('');
  const save = useMutation({
    mutationFn: (overrideReason?: string) => unwrap(api.o[':slug'].tasks[':id'].stages[':stageId'].assignees.$put({
      param: { slug, id: taskId, stageId: stage.id }, json: { assigneeIds: picked, ...(overrideReason ? { overrideReason } : {}) },
    })),
    onSuccess: () => { setEditing(false); setOverride(''); onSaved(); },
  });
  const dutiesClash = save.error instanceof ApiError && save.error.code === 'SEPARATION_OF_DUTIES';
  return (
    <li className={cx('px-4 py-3', isCurrent && 'bg-accent-soft')}>
      <div className="flex items-center gap-2">
        <span className="size-2 rounded-full" style={{ background: stage.color ?? undefined }} />
        <span className="text-[13px] font-medium flex-1">{stage.name}{stage.requiredPasses > 1 && <span className="text-faint font-normal"> · needs {stage.requiredPasses}</span>}</span>
        {canEdit && !editing && <Button variant="ghost" size="sm" onClick={() => { setPicked(people.map((a) => a.assigneeId)); setEditing(true); }} aria-label={`Edit ${stage.name} assignees`}><Pencil className="size-3.5" /></Button>}
      </div>
      {!editing ? (
        <div className="flex flex-wrap gap-1.5 mt-2">
          {people.length === 0 && <span className="text-[12.5px] text-faint">Nobody yet</span>}
          {people.map((a) => (
            <span key={a.id} className="inline-flex items-center gap-1.5 h-7 pl-1 pr-2.5 rounded-full bg-surface-3 border border-border-strong text-[12.5px]">
              <Avatar name={names.get(a.assigneeId) ?? '?'} size={20} />{names.get(a.assigneeId) ?? 'Unknown'}
              {a.status === 'passed' && <Check className="size-3.5 text-success" aria-label="Passed" />}
            </span>
          ))}
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          <div className="max-h-48 overflow-y-auto rounded-lg border border-border divide-y divide-border">
            {candidates.map((m) => (
              <label key={m.id} className="flex items-center gap-2.5 px-3 py-2 text-[13px] cursor-pointer hover:bg-surface-2">
                <input type="checkbox" className="accent-[var(--color-accent)]" checked={picked.includes(m.id)}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m.id] : p.filter((x) => x !== m.id)))} />
                <Avatar name={m.fullName} size={22} />{m.fullName}
              </label>
            ))}
          </div>
          {save.isError && <Notice tone={dutiesClash ? 'warning' : 'danger'}>{errorMessage(save.error)}</Notice>}
          {dutiesClash && (
            <Input value={override} onChange={(e) => setOverride(e.target.value)} placeholder="Reason for the exception (logged)" aria-label="Override reason" />
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setEditing(false); save.reset(); }}>Cancel</Button>
            {dutiesClash
              ? <Button size="sm" variant="secondary" disabled={override.trim().length < 3} loading={save.isPending} onClick={() => save.mutate(override.trim())}>Assign anyway</Button>
              : <Button size="sm" loading={save.isPending} onClick={() => save.mutate(undefined)}>Save</Button>}
          </div>
        </div>
      )}
    </li>
  );
}

/** FR-6.1 / 6.7 — bugs on this task, and "Report bug" for its testers, reviewers and supervisors. */
function Bugs({ slug, data, names }: { slug: string; data: TaskDetail; names: Map<string, string> }) {
  const [raising, setRaising] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const { bugs, canRaiseBug, manageable, task } = data;
  if (!bugs.length && !canRaiseBug) return null;
  const active = bugs.filter((b) => b.status !== 'verified' && b.status !== 'closed').length;
  return (
    <section>
      <div className="flex items-center gap-2 mb-2">
        <h3 className="text-[13px] font-semibold text-muted uppercase tracking-wide">Bugs</h3>
        {bugs.length > 0 && <span className="text-[12px] text-faint">{active} open of {bugs.length}</span>}
        <span className="flex-1" />
        {canRaiseBug && <Button size="sm" variant="secondary" onClick={() => setRaising(true)}><Plus className="size-4" />Report bug</Button>}
      </div>
      {bugs.length === 0 ? <p className="text-[13px] text-faint">No bugs reported.</p> : (
        <ul className="rounded-xl border border-border divide-y divide-border">
          {bugs.map((b) => (
            <li key={b.id}>
              <button onClick={() => setOpen(b.id)} className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] hover:bg-surface-2 cursor-pointer">
                <span className="font-mono text-[12px] text-muted w-14 shrink-0">BTR-{b.number}</span>
                <span className={cx('min-w-0 flex-1 truncate', (b.status === 'verified' || b.status === 'closed') && 'text-muted line-through decoration-faint')}>{b.title}</span>
                <SeverityBadge s={b.severity} />
                <BugStatusBadge s={b.status} />
                <span className="hidden sm:inline w-24 truncate text-right text-[12px] text-muted">{b.assignedTo ? names.get(b.assignedTo) ?? '—' : 'Unassigned'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {raising && <RaiseBugDialog slug={slug} taskId={task.id} canAssign={manageable} onClose={() => setRaising(false)} />}
      {open && <BugDialog slug={slug} bugId={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

function Comments({ slug, taskId, comments, myMembershipId, canModerate, onChange }: {
  slug: string; taskId: string; comments: TaskDetail['comments']; myUserId: string; myMembershipId?: string; canModerate: boolean; onChange: () => void;
}) {
  const [body, setBody] = useState('');
  const add = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].tasks[':id'].comments.$post({ param: { slug, id: taskId }, json: { body } })),
    onSuccess: () => { setBody(''); onChange(); },
  });
  const del = useMutation({
    mutationFn: (commentId: string) => unwrap(api.o[':slug'].tasks[':id'].comments[':commentId'].$delete({ param: { slug, id: taskId, commentId } })),
    onSuccess: onChange,
  });
  return (
    <section>
      <h3 className="text-[13px] font-semibold text-muted uppercase tracking-wide mb-3">Comments</h3>
      <ul className="space-y-3">
        {comments.length === 0 && <li className="text-[13px] text-faint">No comments yet.</li>}
        {comments.map((c) => (
          <li key={c.id} className="flex gap-3">
            <Avatar name={c.authorName ?? 'Former member'} size={28} />
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px]"><b className="font-semibold">{c.authorName ?? 'Former member'}</b> <span className="text-faint">· {relativeTime(c.createdAt)}</span></p>
              <p className="text-[13.5px] whitespace-pre-wrap break-words mt-0.5">{c.body}</p>
            </div>
            {(c.authorId === myMembershipId || canModerate) && (
              <Button variant="ghost" size="sm" aria-label="Delete comment" loading={del.isPending && del.variables === c.id} onClick={() => del.mutate(c.id)}><Trash2 className="size-3.5" /></Button>
            )}
          </li>
        ))}
      </ul>
      <form className="mt-4 flex gap-2 items-end" onSubmit={(e) => { e.preventDefault(); if (body.trim()) add.mutate(); }}>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2} placeholder="Write a comment…" aria-label="New comment"
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && body.trim()) add.mutate(); }}
          className="flex-1 rounded-lg bg-surface-1 border border-border-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft resize-y" />
        <Button type="submit" loading={add.isPending} disabled={!body.trim()} aria-label="Send comment"><Send className="size-4" /></Button>
      </form>
      {add.isError && <Notice tone="danger" className="mt-2">{errorMessage(add.error)}</Notice>}
    </section>
  );
}
