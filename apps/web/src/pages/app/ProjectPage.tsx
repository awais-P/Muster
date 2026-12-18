import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Columns3, FolderPlus, Plus, Rows3, Search, X } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { PRIORITIES, PRIORITY_LABEL, type Priority } from '@muster/shared/client';
import { Dialog } from '../../components/overlays';
import { Button, cx, EmptyState, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { BugCount } from '../../components/bugs';
import { AvatarStack, DueDate, PriorityBadge, taskKey } from '../../components/work';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { membersQuery, projectQuery, projectTasksQuery, type AssignmentRow, type Stage, type TaskFilters, type TaskRow } from '../../lib/queries';
import NotFoundInline from './NotFoundInline';
import { useShell } from './AppShell';

const TaskPanel = lazy(() => import('./TaskPanel'));

/** Keyed by project so search and filters (stage ids) never carry over to another project. */
export default function ProjectPage() {
  const { key = '' } = useParams();
  return <ProjectView key={key} projectKey={key} />;
}

function ProjectView({ projectKey: key }: { projectKey: string }) {
  const { org } = useShell();
  const [params, setParams] = useSearchParams();
  const project = useQuery(projectQuery(org.slug, key));
  const members = useQuery(membersQuery(org.slug));
  const [view, setView] = useState<'list' | 'board'>(() => (localStorage.getItem('muster.view') === 'board' ? 'board' : 'list'));
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<TaskFilters>({});
  const [dialog, setDialog] = useState<'task' | 'section' | null>(null);

  // Debounce typing so search does not fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => ({ ...f, q: search.trim() || undefined })), 250);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => { try { localStorage.setItem('muster.view', view); } catch { /* private mode */ } }, [view]);

  const tasks = useQuery({ ...projectTasksQuery(org.slug, key, filters), enabled: project.isSuccess });
  const names = useMemo(() => new Map((members.data?.members ?? []).map((m) => [m.id, m.fullName])), [members.data]);
  const openTask = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('task', id); else n.delete('task'); return n; });

  if (project.isPending) return <div className="py-24 grid place-items-center"><Spinner /></div>;
  if (project.isError) return <NotFoundInline what="Project" back={`/o/${org.slug}/projects`} />;
  const { project: p, stages, sections } = project.data;
  const filtered = Object.values(filters).some(Boolean);

  return (
    <div className="px-5 md:px-8 py-6 space-y-4">
      <header className="flex flex-wrap items-center gap-3">
        <Link to={`/o/${org.slug}/projects`} className="text-muted hover:text-text p-1 -ml-1 rounded-md" aria-label="All projects"><ArrowLeft className="size-4.5" /></Link>
        <span className="px-2 h-7 grid place-items-center rounded-md bg-accent-soft border border-accent/25 font-mono text-[12px] font-semibold text-accent-text">{p.key}</span>
        <h1 className="text-xl font-semibold tracking-tight truncate">{p.name}</h1>
        <span className="flex-1" />
        <div className="inline-grid grid-cols-2 gap-1 p-1 rounded-lg bg-surface-1 border border-border" role="tablist" aria-label="View">
          {([['list', 'List', Rows3], ['board', 'Board', Columns3]] as const).map(([v, label, Icon]) => (
            <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}
              className={cx('h-7 px-3 rounded-md text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer', view === v ? 'bg-surface-3 text-text' : 'text-muted hover:text-text')}>
              <Icon className="size-3.5" />{label}
            </button>
          ))}
        </div>
        {p.manageable && (
          <>
            <Button variant="secondary" size="sm" onClick={() => setDialog('section')}><FolderPlus className="size-4" />Section</Button>
            <Button size="sm" onClick={() => setDialog('task')}><Plus className="size-4" />New task</Button>
          </>
        )}
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="size-4 text-faint absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search title, ERP-42, CRF…" className="pl-9 h-9" aria-label="Search tasks" />
        </div>
        <Select aria-label="Stage" className="h-9 !w-auto min-w-36" value={filters.stageId ?? ''} onChange={(e) => setFilters((f) => ({ ...f, stageId: e.target.value || undefined }))}>
          <option value="">All stages</option>
          {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <Select aria-label="Assignee" className="h-9 !w-auto min-w-36" value={filters.assigneeId ?? ''} onChange={(e) => setFilters((f) => ({ ...f, assigneeId: e.target.value || undefined }))}>
          <option value="">Anyone</option>
          {(members.data?.members ?? []).filter((m) => m.status === 'active').map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
        </Select>
        <Select aria-label="Priority" className="h-9 !w-auto min-w-36" value={filters.priority ?? ''} onChange={(e) => setFilters((f) => ({ ...f, priority: (e.target.value || undefined) as Priority | undefined }))}>
          <option value="">Any priority</option>
          {PRIORITIES.map((x) => <option key={x} value={x}>{PRIORITY_LABEL[x]}</option>)}
        </Select>
        {filtered && <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setFilters({}); }}><X className="size-4" />Clear</Button>}
        {tasks.isFetching && <Spinner />}
      </div>

      {tasks.isError ? <Notice tone="danger">{errorMessage(tasks.error)}</Notice>
        : !tasks.data ? <div className="py-16 grid place-items-center"><Spinner /></div>
        : tasks.data.tasks.length === 0 ? (
          <div className="rounded-[var(--radius-card)] border border-border bg-surface-1">
            <EmptyState icon={<Rows3 className="size-5" />} title={filtered ? 'No tasks match these filters' : 'No tasks yet'}>
              {!filtered && p.manageable ? 'Add the first task, or create sections to group them like your sheet.' : null}
            </EmptyState>
          </div>
        ) : view === 'list' ? (
          <ListView projectKey={p.key} stages={stages} sections={sections} tasks={tasks.data.tasks} assignments={tasks.data.assignments} names={names} onOpen={openTask} />
        ) : (
          <BoardView projectKey={p.key} stages={stages} tasks={tasks.data.tasks} assignments={tasks.data.assignments} names={names} onOpen={openTask} />
        )}

      {dialog === 'task' && <NewTaskDialog slug={org.slug} projectKey={p.key} sections={sections} onClose={() => setDialog(null)} onCreated={openTask} />}
      {dialog === 'section' && <NewSectionDialog slug={org.slug} projectKey={p.key} onClose={() => setDialog(null)} />}
      {params.get('task') && (
        <Suspense fallback={null}>
          <TaskPanel slug={org.slug} taskId={params.get('task')!} onClose={() => openTask(null)} />
        </Suspense>
      )}
    </div>
  );
}

type ViewProps = { projectKey: string; stages: Stage[]; tasks: TaskRow[]; assignments: AssignmentRow[]; names: Map<string, string>; onOpen: (id: string) => void };

/** Who is on a stage of a task, latest round only. */
function useAssigneeIndex(assignments: AssignmentRow[]) {
  return useMemo(() => {
    const latest = new Map<string, number>();
    for (const a of assignments) latest.set(`${a.taskId}:${a.stageId}`, Math.max(latest.get(`${a.taskId}:${a.stageId}`) ?? 0, a.round));
    const idx = new Map<string, AssignmentRow[]>();
    for (const a of assignments) {
      const k = `${a.taskId}:${a.stageId}`;
      if (a.round === latest.get(k)) idx.set(k, [...(idx.get(k) ?? []), a]);
    }
    return idx;
  }, [assignments]);
}

/** FR-3.5 — the sheet layout: sections as group rows, one column per stage. */
function ListView({ projectKey, stages, sections, tasks, assignments, names, onOpen }: ViewProps & { sections: { id: string; name: string }[] }) {
  const idx = useAssigneeIndex(assignments);
  const workStages = stages.filter((s) => s.kind !== 'done');
  const groups = [...sections.map((s) => ({ id: s.id as string | null, name: s.name })), { id: null, name: 'No section' }]
    .map((g) => ({ ...g, rows: tasks.filter((t) => t.sectionId === g.id) }))
    .filter((g) => g.rows.length);
  const stageOrder = new Map(stages.map((s) => [s.id, s.position]));
  return (
    <div className="rounded-[var(--radius-card)] border border-border bg-surface-1 overflow-x-auto">
      <table className="w-full text-[13px] border-collapse min-w-[860px]">
        <thead className="sticky top-0 bg-surface-2 z-10">
          <tr className="text-left text-[11.5px] uppercase tracking-wide text-faint">
            <th className="px-4 py-2.5 font-medium w-20">Key</th>
            <th className="px-3 py-2.5 font-medium">Task</th>
            <th className="px-3 py-2.5 font-medium w-20">CRF #</th>
            {workStages.map((s) => (
              <th key={s.id} className="px-3 py-2.5 font-medium whitespace-nowrap">
                <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: s.color ?? undefined }} />{s.name}</span>
              </th>
            ))}
            <th className="px-3 py-2.5 font-medium w-24">Priority</th>
            <th className="px-4 py-2.5 font-medium w-28">Due</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <GroupRows key={g.id ?? 'none'} name={g.name} span={5 + workStages.length}>
              {g.rows.map((t) => {
                const done = t.status === 'done';
                const current = stageOrder.get(t.currentStageId) ?? 0;
                return (
                  <tr key={t.id} onClick={() => onOpen(t.id)} className="border-t border-border hover:bg-surface-2 cursor-pointer">
                    <td className="px-4 py-2.5 font-mono text-[12px] text-muted whitespace-nowrap">{taskKey(projectKey, t.number)}</td>
                    <td className="px-3 py-2.5 font-medium max-w-[320px]"><span className="flex items-center gap-2"><button type="button" className="truncate text-left cursor-pointer hover:underline focus-visible:underline outline-none" onClick={(e) => { e.stopPropagation(); onOpen(t.id); }}>{t.title}</button><BugCount n={t.openBugs} /></span></td>
                    <td className="px-3 py-2.5 text-muted">{t.externalRef ?? '—'}</td>
                    {workStages.map((s) => {
                      const people = idx.get(`${t.id}:${s.id}`) ?? [];
                      const isCurrent = s.id === t.currentStageId && !done;
                      const passed = done || s.position < current;
                      return (
                        <td key={s.id} className={cx('px-3 py-2', isCurrent && 'bg-accent-soft')} style={isCurrent ? { boxShadow: `inset 2px 0 0 ${s.color ?? 'var(--color-accent)'}` } : undefined}>
                          <span className="inline-flex items-center gap-1.5">
                            <AvatarStack names={people.map((a) => names.get(a.assigneeId) ?? '?')} size={20} />
                            {passed && people.length > 0 && <Check className="size-3.5 text-success" aria-label="Passed" />}
                          </span>
                        </td>
                      );
                    })}
                    <td className="px-3 py-2.5"><PriorityBadge p={t.priority} compact /></td>
                    <td className="px-4 py-2.5"><DueDate at={t.dueAt} done={done} /></td>
                  </tr>
                );
              })}
            </GroupRows>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GroupRows({ name, span, children }: { name: string; span: number; children: React.ReactNode }) {
  return (
    <>
      <tr className="border-t border-border-strong bg-surface-1">
        <td colSpan={span} className="px-4 pt-4 pb-2 text-[14px] font-semibold tracking-tight">{name}</td>
      </tr>
      {children}
    </>
  );
}

/** FR-3.6 — one column per stage. */
function BoardView({ projectKey, stages, tasks, assignments, names, onOpen }: ViewProps) {
  const idx = useAssigneeIndex(assignments);
  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {stages.map((s) => {
        const col = tasks.filter((t) => t.currentStageId === s.id);
        return (
          <section key={s.id} className="w-72 shrink-0 rounded-[var(--radius-card)] bg-surface-1 border border-border">
            <header className="flex items-center gap-2 px-3.5 py-3 border-b border-border">
              <span className="size-2.5 rounded-full" style={{ background: s.color ?? undefined }} />
              <h2 className="font-semibold text-[13.5px] flex-1">{s.name}</h2>
              <span className="text-[12px] text-faint">{col.length}</span>
            </header>
            <ul className="p-2 space-y-2 min-h-24">
              {col.map((t) => (
                <li key={t.id}>
                  <button onClick={() => onOpen(t.id)} className="w-full text-left rounded-lg bg-surface-2 border border-border hover:border-accent/50 p-3 cursor-pointer">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11.5px] text-muted">{taskKey(projectKey, t.number)}</span>
                      <span className="flex items-center gap-1"><BugCount n={t.openBugs} /><PriorityBadge p={t.priority} compact /></span>
                    </div>
                    <p className="font-medium text-[13px] mt-1.5 line-clamp-2">{t.title}</p>
                    <div className="flex items-center justify-between mt-2.5 text-[12px]">
                      <AvatarStack names={(idx.get(`${t.id}:${s.id}`) ?? []).map((a) => names.get(a.assigneeId) ?? '?')} size={20} />
                      <DueDate at={t.dueAt} done={t.status === 'done'} />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** Converts a yyyy-mm-dd date input to the end of that day in local time (ISO with offset). */
export const dueFromDateInput = (v: string) => (v ? new Date(`${v}T23:59:00`).toISOString() : null);

function NewTaskDialog({ slug, projectKey, sections, onClose, onCreated }: { slug: string; projectKey: string; sections: { id: string; name: string }[]; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ title: '', externalRef: '', sectionId: '', priority: 'medium' as Priority, due: '', hours: '' });
  const create = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].projects[':key'].tasks.$post({
      param: { slug, key: projectKey },
      json: {
        title: f.title, externalRef: f.externalRef || null, sectionId: f.sectionId || null, priority: f.priority,
        dueAt: dueFromDateInput(f.due), estimateMinutes: f.hours ? Math.round(Number(f.hours) * 60) : null,
      },
    })),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['org', slug] }); onClose(); onCreated(r.task.id); },
  });
  const fields = fieldErrors(create.error);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <Dialog open onClose={onClose} title="New task" width={520}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {create.isError && !Object.keys(fields).length && <Notice tone="danger">{errorMessage(create.error)}</Notice>}
        <Field label="Title" htmlFor="t-title" error={fields.title}><Input id="t-title" value={f.title} onChange={set('title')} placeholder="Revise Deal" invalid={!!fields.title} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="CRF # / client reference" htmlFor="t-ref" error={fields.externalRef}><Input id="t-ref" value={f.externalRef} onChange={set('externalRef')} placeholder="52448" /></Field>
          <Field label="Section" htmlFor="t-sec">
            <Select id="t-sec" value={f.sectionId} onChange={set('sectionId')}>
              <option value="">No section</option>
              {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Priority" htmlFor="t-pri">
            <Select id="t-pri" value={f.priority} onChange={set('priority')}>{PRIORITIES.map((x) => <option key={x} value={x}>{PRIORITY_LABEL[x]}</option>)}</Select>
          </Field>
          <Field label="Due date" htmlFor="t-due"><Input id="t-due" type="date" value={f.due} onChange={set('due')} /></Field>
          <Field label="Estimate (hours)" htmlFor="t-est" error={fields.estimateMinutes}><Input id="t-est" type="number" min="0.25" step="0.25" value={f.hours} onChange={set('hours')} placeholder="4" /></Field>
        </div>
        <p className="text-[12.5px] text-faint">It starts in the first stage. Assign people per stage from the task panel.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending}>Create task</Button>
        </div>
      </form>
    </Dialog>
  );
}

function NewSectionDialog({ slug, projectKey, onClose }: { slug: string; projectKey: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].projects[':key'].sections.$post({ param: { slug, key: projectKey }, json: { name } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['org', slug, 'project', projectKey] }); onClose(); },
  });
  const fields = fieldErrors(create.error);
  return (
    <Dialog open onClose={onClose} title="New section" description="Group tasks like the bold rows in your sheet, e.g. Sales or Inventory.">
      <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }} className="space-y-4" noValidate>
        {create.isError && !Object.keys(fields).length && <Notice tone="danger">{errorMessage(create.error)}</Notice>}
        <Field label="Name" htmlFor="s-name" error={fields.name}><Input id="s-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Sales" invalid={!!fields.name} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending}>Add section</Button>
        </div>
      </form>
    </Dialog>
  );
}
