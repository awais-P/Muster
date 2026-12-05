import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderKanban, Plus, Workflow } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { atLeast, suggestProjectKey } from '@muster/shared/client';
import { Dialog } from '../../components/overlays';
import { Badge, Button, Card, EmptyState, Field, Input, Notice, Select, Spinner } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { orgQuery, pipelinesQuery, projectsQuery, teamsQuery } from '../../lib/queries';
import { useShell } from './AppShell';

/** FR-3.1 — projects, each with a short key and a pipeline. */
export default function ProjectsPage() {
  const { org } = useShell();
  const projects = useQuery(projectsQuery(org.slug));
  const teams = useQuery(teamsQuery(org.slug));
  const [creating, setCreating] = useState(false);
  const canCreate = atLeast(org.role, 'supervisor');
  const teamName = new Map((teams.data?.teams ?? []).map((t) => [t.id, t.name]));

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="text-[13px] text-muted mt-1">Each project runs its tasks through a pipeline of stages.</p>
        </div>
        <div className="flex gap-2">
          <Link to={`/o/${org.slug}/pipelines`}><Button variant="secondary"><Workflow className="size-4" />Pipelines</Button></Link>
          {canCreate && <Button onClick={() => setCreating(true)}><Plus className="size-4" />New project</Button>}
        </div>
      </header>

      {projects.isPending ? <div className="py-16 grid place-items-center"><Spinner /></div>
        : projects.isError ? <Notice tone="danger">{errorMessage(projects.error)}</Notice>
        : projects.data.projects.length === 0 ? (
          <Card><EmptyState icon={<FolderKanban className="size-5" />} title="No projects yet">
            {canCreate ? 'Create a project from the Software QA template to replace your tracker sheet.' : 'A supervisor has not created any projects yet.'}
          </EmptyState></Card>
        ) : (
          <Card>
            <ul className="divide-y divide-border">
              {projects.data.projects.map((p) => (
                <li key={p.id}>
                  <Link to={`/o/${org.slug}/p/${p.key}`} className="flex items-center gap-4 px-5 py-4 hover:bg-surface-2 transition-colors">
                    <span className="size-10 rounded-lg bg-accent-soft border border-accent/25 grid place-items-center font-mono text-[12px] font-semibold text-accent-text shrink-0">{p.key}</span>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate">{p.name}</p>
                      <p className="text-[12.5px] text-muted truncate">{p.teamId ? teamName.get(p.teamId) ?? 'Team' : 'No team'}{p.description ? ` · ${p.description}` : ''}</p>
                    </div>
                    {p.status !== 'active' && <Badge tone="warning">{p.status === 'on_hold' ? 'On hold' : 'Archived'}</Badge>}
                    <span className="text-[12.5px] text-muted whitespace-nowrap"><b className="text-text">{p.openCount}</b> open · {p.taskCount} total</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      {creating && <NewProjectDialog slug={org.slug} onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewProjectDialog({ slug, onClose }: { slug: string; onClose: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { org } = useShell();
  const me = useQuery(orgQuery(slug)).data?.membership.id;
  const pipelines = useQuery(pipelinesQuery(slug)).data?.pipelines ?? [];
  const allTeams = useQuery(teamsQuery(slug)).data?.teams ?? [];
  const teams = atLeast(org.role, 'admin') ? allTeams : allTeams.filter((t) => t.leadId === me);
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [teamId, setTeamId] = useState('');
  const [pipelineId, setPipelineId] = useState('');
  const shownKey = keyTouched ? key : suggestProjectKey(name);
  const chosenPipeline = pipelineId || pipelines.find((p) => p.isDefault)?.id || '';
  const create = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].projects.$post({ param: { slug }, json: { name, key: shownKey, teamId: teamId || null, ...(chosenPipeline ? { pipelineId: chosenPipeline } : {}) } })),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['org', slug] }); navigate(`/o/${slug}/p/${r.project.key}`); },
  });
  const fields = fieldErrors(create.error);
  const stages = pipelines.find((p) => p.id === chosenPipeline)?.stages ?? [];
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <Dialog open onClose={onClose} title="New project" width={500}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {create.isError && !Object.keys(fields).length && <Notice tone="danger">{errorMessage(create.error)}</Notice>}
        <div className="grid grid-cols-[1fr_120px] gap-3">
          <Field label="Name" htmlFor="p-name" error={fields.name}>
            <Input id="p-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Real Estate ERP" invalid={!!fields.name} />
          </Field>
          <Field label="Key" htmlFor="p-key" error={fields.key}>
            <Input id="p-key" value={shownKey} onChange={(e) => { setKeyTouched(true); setKey(e.target.value.toUpperCase()); }} maxLength={10} className="font-mono" invalid={!!fields.key} />
          </Field>
        </div>
        <Field label="Team" htmlFor="p-team" hint="The team’s lead manages this project." error={fields.teamId}>
          <Select id="p-team" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            <option value="">No team</option>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="Pipeline" htmlFor="p-pipe" hint={stages.length ? stages.map((s) => s.name).join(' → ') : undefined}>
          <Select id="p-pipe" value={chosenPipeline} onChange={(e) => setPipelineId(e.target.value)}>
            {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isDefault ? ' (default)' : ''}</option>)}
          </Select>
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending}>Create project</Button>
        </div>
      </form>
    </Dialog>
  );
}
