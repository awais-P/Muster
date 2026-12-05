import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Star, Trash2, Workflow } from 'lucide-react';
import { Link } from 'react-router';
import { atLeast, type StageKind } from '@muster/shared/client';
import { Dialog } from '../../components/overlays';
import { Badge, Button, Card, cx, EmptyState, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { membersQuery, pipelinesQuery } from '../../lib/queries';
import { useShell } from './AppShell';

type Pipeline = Awaited<ReturnType<NonNullable<ReturnType<typeof pipelinesQuery>['queryFn']>>> extends { pipelines: (infer P)[] } ? P : never;
type Draft = {
  key: string; id?: string; name: string; kind: StageKind; requiredPasses: number; sendBackToKey: string | null;
  defaultAssigneeId: string | null; separateDuties: boolean; blockOnOpenBugs: boolean; skipWhenNoBugs: boolean; color: string;
};
const KIND_LABEL: Record<StageKind, string> = { work: 'Work', review: 'Review', qa: 'QA', approval: 'Approval', done: 'Done' };

const toDraft = (p: Pipeline): Draft[] => p.stages.map((s) => ({
  key: s.id, id: s.id, name: s.name, kind: s.kind, requiredPasses: s.requiredPasses, sendBackToKey: s.sendBackToId,
  defaultAssigneeId: s.defaultAssigneeId, separateDuties: s.separateDuties, blockOnOpenBugs: s.blockOnOpenBugs, skipWhenNoBugs: s.skipWhenNoBugs,
  color: s.color ?? '#8b5cf6',
}));

/** FR-4.1, 4.2, 4.9 — pipelines and their stage rules. */
export default function PipelinesPage() {
  const { org } = useShell();
  const q = useQuery(pipelinesQuery(org.slug));
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = q.data?.pipelines ?? [];
  const current = list.find((p) => p.id === selected) ?? list.find((p) => p.isDefault) ?? list[0];

  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link to={`/o/${org.slug}/projects`} className="text-muted hover:text-text p-1 -ml-1 rounded-md" aria-label="Projects"><ArrowLeft className="size-4.5" /></Link>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Pipelines</h1>
            <p className="text-[13px] text-muted mt-1">The stages every task moves through, and the rules for each stage.</p>
          </div>
        </div>
        {atLeast(org.role, 'supervisor') && <Button onClick={() => setCreating(true)}><Plus className="size-4" />New pipeline</Button>}
      </header>

      {q.isPending ? <div className="py-16 grid place-items-center"><Spinner /></div>
        : q.isError ? <Notice tone="danger">{errorMessage(q.error)}</Notice>
        : (
          <div className="grid lg:grid-cols-[260px_1fr] gap-6 items-start">
            <Card className="p-2">
              {list.map((p) => (
                <button key={p.id} onClick={() => setSelected(p.id)}
                  className={cx('w-full text-left rounded-lg px-3 py-2.5 cursor-pointer', current?.id === p.id ? 'bg-accent-soft' : 'hover:bg-surface-3')}>
                  <span className="flex items-center gap-2 font-medium text-[13.5px]">{p.name}{p.isDefault && <Star className="size-3.5 text-warning fill-warning" aria-label="Default" />}</span>
                  <span className="block text-[12px] text-muted mt-0.5">{p.stages.length} stages · {p.projectCount} project{p.projectCount === 1 ? '' : 's'}</span>
                </button>
              ))}
            </Card>
            {current ? <Editor key={current.id + JSON.stringify(current.stages)} slug={org.slug} pipeline={current} isAdmin={atLeast(org.role, 'admin')} />
              : <Card><EmptyState icon={<Workflow className="size-5" />} title="No pipelines" /></Card>}
          </div>
        )}
      {creating && <NewPipelineDialog slug={org.slug} pipelines={list} onClose={() => setCreating(false)} onCreated={setSelected} />}
    </div>
  );
}

function Editor({ slug, pipeline, isAdmin }: { slug: string; pipeline: Pipeline; isAdmin: boolean }) {
  const qc = useQueryClient();
  const members = useQuery(membersQuery(slug)).data?.members.filter((m) => m.status === 'active') ?? [];
  const original = useMemo(() => toDraft(pipeline), [pipeline]);
  const [rows, setRows] = useState<Draft[]>(original);
  const [name, setName] = useState(pipeline.name);
  useEffect(() => { setRows(original); setName(pipeline.name); }, [original, pipeline.name]);
  const dirty = JSON.stringify(rows) !== JSON.stringify(original) || name !== pipeline.name;
  const ro = !pipeline.editable;
  const refresh = () => qc.invalidateQueries({ queryKey: ['org', slug] });

  const save = useMutation({
    mutationFn: async () => {
      if (name !== pipeline.name) await unwrap(api.o[':slug'].pipelines[':id'].$patch({ param: { slug, id: pipeline.id }, json: { name } }));
      const index = new Map(rows.map((r, i) => [r.key, i]));
      return unwrap(api.o[':slug'].pipelines[':id'].stages.$put({
        param: { slug, id: pipeline.id },
        json: { stages: rows.map((r) => ({
          ...(r.id ? { id: r.id } : {}), name: r.name.trim(), kind: r.kind, requiredPasses: r.requiredPasses,
          sendBackToIndex: r.sendBackToKey && index.has(r.sendBackToKey) ? index.get(r.sendBackToKey)! : null,
          defaultAssigneeId: r.defaultAssigneeId, separateDuties: r.separateDuties, blockOnOpenBugs: r.blockOnOpenBugs, skipWhenNoBugs: r.skipWhenNoBugs, color: r.color,
        })) },
      }));
    },
    onSuccess: () => void refresh(),
  });
  const makeDefault = useMutation({ mutationFn: () => unwrap(api.o[':slug'].pipelines[':id'].$patch({ param: { slug, id: pipeline.id }, json: { isDefault: true } })), onSuccess: () => void refresh() });
  const archive = useMutation({ mutationFn: () => unwrap(api.o[':slug'].pipelines[':id'].$delete({ param: { slug, id: pipeline.id } })), onSuccess: () => void refresh() });

  const update = (i: number, patch: Partial<Draft>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) => setRows((rs) => { const n = [...rs]; [n[i], n[i + d]] = [n[i + d]!, n[i]!]; return n; });
  const add = () => setRows((rs) => [...rs.slice(0, -1), {
    key: `new-${Date.now()}`, name: `Stage ${rs.length}`, kind: 'work', requiredPasses: 1, sendBackToKey: null, defaultAssigneeId: null,
    separateDuties: false, blockOnOpenBugs: false, skipWhenNoBugs: false, color: '#60a5fa',
  }, rs[rs.length - 1]!]);
  const error = save.error ?? makeDefault.error ?? archive.error;
  const fields = fieldErrors(save.error);

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {ro ? <h2 className="text-lg font-semibold">{pipeline.name}</h2>
          : <Input value={name} onChange={(e) => setName(e.target.value)} className="max-w-xs h-9 font-semibold" aria-label="Pipeline name" />}
        {pipeline.isDefault && <Badge tone="warning"><Star className="size-3" />Default</Badge>}
        <span className="flex-1" />
        {isAdmin && !pipeline.isDefault && <Button variant="ghost" size="sm" loading={makeDefault.isPending} onClick={() => makeDefault.mutate()}>Make default</Button>}
        {!ro && !pipeline.isDefault && <Button variant="ghost" size="sm" loading={archive.isPending} onClick={() => archive.mutate()}><Trash2 className="size-4" />Archive</Button>}
      </div>
      {ro && <Notice tone="info">Only Admins{pipeline.createdBy ? ' and its creator' : ''} can edit this pipeline. Create a copy to make your own.</Notice>}
      {error && <Notice tone="danger">{errorMessage(error)}{fields.stages ? ` ${fields.stages}` : ''}</Notice>}

      <ol className="space-y-2.5">
        {rows.map((r, i) => {
          const isDone = r.kind === 'done';
          const earlier = rows.slice(0, i).filter((x) => x.kind !== 'done');
          return (
            <li key={r.key} className="rounded-xl border border-border bg-surface-2 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="size-6 rounded-md bg-surface-3 grid place-items-center text-[12px] text-muted font-mono">{i + 1}</span>
                <input type="color" value={r.color} disabled={ro} onChange={(e) => update(i, { color: e.target.value })} aria-label="Colour"
                  className="size-7 rounded-md bg-transparent border border-border-strong cursor-pointer disabled:cursor-default" />
                <Input value={r.name} disabled={ro} onChange={(e) => update(i, { name: e.target.value })} className="h-8 flex-1 min-w-40" aria-label="Stage name" />
                <Select value={r.kind} disabled={ro || isDone} onChange={(e) => update(i, { kind: e.target.value as StageKind })} className="h-8 !w-32" aria-label="Stage kind">
                  {(isDone ? ['done'] : ['work', 'review', 'qa', 'approval']).map((k) => <option key={k} value={k}>{KIND_LABEL[k as StageKind]}</option>)}
                </Select>
                {!ro && !isDone && (
                  <span className="flex gap-0.5">
                    <Button variant="ghost" size="sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp className="size-4" /></Button>
                    <Button variant="ghost" size="sm" disabled={i >= rows.length - 2} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown className="size-4" /></Button>
                    <Button variant="ghost" size="sm" disabled={rows.length <= 2} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} aria-label="Remove stage"><Trash2 className="size-4" /></Button>
                  </span>
                )}
              </div>
              {!isDone && (
                <div className="grid sm:grid-cols-3 gap-2.5">
                  <Field label="Passes needed" htmlFor={`p-${r.key}`}>
                    <Input id={`p-${r.key}`} type="number" min={1} max={10} value={r.requiredPasses} disabled={ro} className="h-8"
                      onChange={(e) => update(i, { requiredPasses: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })} />
                  </Field>
                  <Field label="Can send back to" htmlFor={`b-${r.key}`}>
                    <Select id={`b-${r.key}`} value={r.sendBackToKey ?? ''} disabled={ro || i === 0} className="h-8" onChange={(e) => update(i, { sendBackToKey: e.target.value || null })}>
                      <option value="">Cannot send back</option>
                      {earlier.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Default assignee" htmlFor={`a-${r.key}`}>
                    <Select id={`a-${r.key}`} value={r.defaultAssigneeId ?? ''} disabled={ro} className="h-8" onChange={(e) => update(i, { defaultAssigneeId: e.target.value || null })}>
                      <option value="">Chosen by supervisor</option>
                      {members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
                    </Select>
                  </Field>
                </div>
              )}
              {!isDone && (
                <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px]">
                  {([['separateDuties', 'Separate duties (no one from earlier stages)'], ['blockOnOpenBugs', 'Block while bugs are open'], ['skipWhenNoBugs', 'Skip when there are no bugs']] as const).map(([k, label]) => (
                    <label key={k} className={cx('inline-flex items-center gap-2', ro ? 'opacity-70' : 'cursor-pointer')}>
                      <input type="checkbox" checked={r[k]} disabled={ro} onChange={(e) => update(i, { [k]: e.target.checked })} className="accent-[var(--color-accent)]" />{label}
                    </label>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {!ro && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={add} disabled={rows.length >= 15}><Plus className="size-4" />Add stage</Button>
          <span className="flex-1" />
          {dirty && <Button variant="ghost" onClick={() => { setRows(original); setName(pipeline.name); save.reset(); }}>Discard</Button>}
          <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>Save pipeline</Button>
        </div>
      )}
      {pipeline.projectCount > 0 && !ro && <p className="text-[12px] text-faint">Used by {pipeline.projectCount} project(s). Changes apply to their tasks immediately; a stage that still has tasks cannot be removed.</p>}
    </Card>
  );
}

function NewPipelineDialog({ slug, pipelines, onClose, onCreated }: { slug: string; pipelines: Pipeline[]; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [copyFromId, setCopy] = useState(pipelines.find((p) => p.isDefault)?.id ?? '');
  const create = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].pipelines.$post({ param: { slug }, json: { name, ...(copyFromId ? { copyFromId } : {}) } })),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['org', slug, 'pipelines'] }); onCreated(r.pipeline.id); onClose(); },
  });
  const fields = fieldErrors(create.error);
  return (
    <Dialog open onClose={onClose} title="New pipeline" description="Start from a copy, then change its stages.">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }} noValidate>
        {create.isError && !Object.keys(fields).length && <Notice tone="danger">{errorMessage(create.error)}</Notice>}
        <Field label="Name" htmlFor="np-name" error={fields.name}><Input id="np-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Hotfix flow" /></Field>
        <Field label="Copy stages from" htmlFor="np-copy">
          <Select id="np-copy" value={copyFromId} onChange={(e) => setCopy(e.target.value)}>
            {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending}>Create</Button>
        </div>
      </form>
    </Dialog>
  );
}
