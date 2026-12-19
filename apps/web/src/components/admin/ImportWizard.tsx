// FR-14.3: import tasks from a spreadsheet. Upload → map columns → preview (dry run, nothing written) → import.
// Default column guesses follow the spec's Appendix A (the team's QA sheet).
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CheckCircle2, FileSpreadsheet, TriangleAlert, Upload } from 'lucide-react';
import { Link } from 'react-router';
import { api, errorMessage, unwrap } from '../../lib/api';
import { membersQuery, projectQuery, projectsQuery, type Stage } from '../../lib/queries';
import { Badge, Button, Card, CardHeader, cx, Field, Notice, Select, Spinner } from '../ui';
import { parseCsv } from './csv';

const MAX_ROWS = 2000;
const FIELDS = [
  ['title', 'Task title'], ['externalRef', 'CRF # / reference'], ['section', 'Section'], ['priority', 'Priority'], ['dueAt', 'Due date'],
  ['estimateHours', 'Estimate (hours)'], ['description', 'Description'], ['stage', 'Current stage'], ['status', 'Final status (done / open / cancelled)'],
] as const;
type TaskField = (typeof FIELDS)[number][0];
type Mapping = '' | TaskField | `assignee:${string}` | `passed:${string}`;
type Row = {
  line: number; title: string; externalRef?: string; section?: string; priority?: string; dueAt?: string; estimateHours?: string; description?: string;
  stage?: string; status?: string; assignees?: Record<string, string>; stageStatus?: Record<string, string[]>;
};

/** Appendix A defaults: "Menu Options List" → title, "CRF #" → reference, "ASSIGNED TO" → Development, "Tester 1" → QA passes … */
function guess(header: string, stages: Stage[]): Mapping {
  const h = header.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!h) return '';
  const working = stages.filter((s) => s.kind !== 'done');
  const first = working[0];
  const byKind = (k: string) => working.find((s) => s.kind === k);
  const named = working.find((s) => h.includes(s.name.toLowerCase()));
  const isStatus = /status|state|result/.test(h);
  if (/\bbtr\b|\bbug/.test(h)) return '';
  if (/final status|overall status/.test(h)) return 'status';
  if (/current stage|^stage$/.test(h)) return 'stage';
  if (/tester|\bqa\b|testing/.test(h)) { const qa = byKind('qa') ?? named; if (qa) return isStatus || /^tester \d$/.test(h) ? `passed:${qa.id}` : `assignee:${qa.id}`; }
  if (/^dev\b|dev\.|developer|development/.test(h) && first) return isStatus ? `passed:${first.id}` : `assignee:${first.id}`;
  if (named) return isStatus ? `passed:${named.id}` : /assign|by\b|name|owner/.test(h) ? `assignee:${named.id}` : '';
  if (/assigned to|assignee|responsible/.test(h) && first) return `assignee:${first.id}`;
  if (/crf|\bref\b|reference|ticket/.test(h)) return 'externalRef';
  if (/priority/.test(h)) return 'priority';
  if (/due|deadline|target date/.test(h)) return 'dueAt';
  if (/estimate|effort|hours/.test(h)) return 'estimateHours';
  if (/description|details|notes?|remarks/.test(h)) return 'description';
  if (/section|module|group|category/.test(h)) return 'section';
  if (/menu|task|title|feature|item|option|name/.test(h)) return 'title';
  return '';
}
function guessAll(headers: string[], stages: Stage[]): Mapping[] {
  const used = new Set<string>();
  return headers.map((hd) => {
    const g = guess(hd, stages);
    if (!g.includes(':') && g && used.has(g)) return ''; // single fields: first column wins
    used.add(g);
    return g;
  });
}

/** The header row is the first one with at least two filled cells (title rows above it are skipped). */
const headerGuess = (grid: string[][]) => Math.max(0, grid.findIndex((r) => r.filter((c) => c.trim()).length >= 2));

function buildRows(grid: string[][], headerRow: number, mapping: Mapping[], sectionRows: boolean) {
  const rows: Row[] = [];
  let section: string | undefined, sections = 0;
  for (let i = headerRow + 1; i < grid.length; i++) {
    const cells = grid[i]!;
    if (!cells.some((c) => c.trim())) continue;
    if (sectionRows && cells[0]?.trim() && cells.slice(1).every((c) => !c.trim())) { section = cells[0].trim(); sections++; continue; }
    const row: Row = { line: i + 1, title: '' };
    mapping.forEach((m, j) => {
      const v = (cells[j] ?? '').trim();
      if (!m) return;
      if (m.startsWith('assignee:')) { if (v) { const id = m.slice(9); row.assignees = { ...row.assignees, [id]: row.assignees?.[id] ? `${row.assignees[id]}, ${v}` : v }; } return; }
      if (m.startsWith('passed:')) { const id = m.slice(7); row.stageStatus = { ...row.stageStatus, [id]: [...(row.stageStatus?.[id] ?? []), v] }; return; }
      if (v) row[m as TaskField] = v;
    });
    if (!row.section && section) row.section = section;
    rows.push(row);
  }
  return { rows, sections };
}

type Step = 'upload' | 'map' | 'preview' | 'done';

export function ImportWizard({ slug }: { slug: string }) {
  const [step, setStep] = useState<Step>('upload');
  const [projectKey, setProjectKey] = useState('');
  const [grid, setGrid] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState('');
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<Mapping[]>([]);
  const [sectionRows, setSectionRows] = useState(true);
  const projects = useQuery(projectsQuery(slug)).data?.projects.filter((p) => p.manageable && p.status !== 'archived') ?? [];
  const project = useQuery({ ...projectQuery(slug, projectKey), enabled: !!projectKey });
  const stages = useMemo(() => project.data?.stages ?? [], [project.data]);

  const headers = grid?.[headerRow] ?? [];
  const built = useMemo(() => (grid ? buildRows(grid, headerRow, mapping, sectionRows) : { rows: [], sections: 0 }), [grid, headerRow, mapping, sectionRows]);

  function load(text: string, name: string) {
    const g = parseCsv(text).map((r) => r.map((c) => c.replace(/\u00a0/g, ' ')));
    setGrid(g);
    setFileName(name);
    const hr = headerGuess(g);
    setHeaderRow(hr);
    setMapping(guessAll(g[hr] ?? [], stages));
  }

  const steps: [Step, string][] = [['upload', 'Upload'], ['map', 'Map columns'], ['preview', 'Preview'], ['done', 'Import']];
  return (
    <div className="space-y-5">
      <ol className="flex flex-wrap gap-2 text-[12.5px]" aria-label="Import steps">
        {steps.map(([s, label], i) => (
          <li key={s} aria-current={step === s ? 'step' : undefined}
            className={cx('flex items-center gap-1.5 h-7 px-2.5 rounded-full border', step === s ? 'border-accent/50 bg-accent-soft text-text' : 'border-border text-faint')}>
            <span className="tabular-nums">{i + 1}</span>{label}
          </li>
        ))}
      </ol>

      {step === 'upload' && (
        <Card>
          <CardHeader title="Choose a project and a file" description="CSV from Excel or Google Sheets. In Google Sheets: File → Download → Comma-separated values (.csv)." />
          <div className="px-5 pb-5 space-y-4">
            <Field label="Import into project" htmlFor="imp-project" hint={!projects.length ? 'You need a project you manage. Create one first.' : undefined}>
              <Select id="imp-project" value={projectKey} onChange={(e) => setProjectKey(e.target.value)}>
                <option value="">Choose a project…</option>
                {projects.map((p) => <option key={p.id} value={p.key}>{p.key} — {p.name}</option>)}
              </Select>
            </Field>
            <div className="grid md:grid-cols-2 gap-4">
              <label className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border-strong bg-surface-2/50 px-4 py-8 text-center cursor-pointer hover:border-accent/50 focus-within:border-accent">
                <Upload className="size-5 text-accent-text" aria-hidden />
                <span className="text-[13.5px] font-medium">{fileName || 'Choose a CSV file'}</span>
                <span className="text-[12px] text-faint">.csv or .tsv, up to {MAX_ROWS} task rows</span>
                <input type="file" accept=".csv,.tsv,.txt,text/csv" className="sr-only"
                  onChange={async (e) => { const f = e.target.files?.[0]; if (f) load(await f.text(), f.name); }} />
              </label>
              <div className="space-y-1.5">
                <label htmlFor="imp-paste" className="text-[13px] font-medium text-muted">…or paste the cells</label>
                <textarea id="imp-paste" rows={6} placeholder="Copy the rows (with the header row) from the sheet and paste here"
                  onChange={(e) => e.target.value.trim() ? load(e.target.value, 'Pasted cells') : setGrid(null)}
                  className="w-full rounded-lg bg-surface-1 border border-border-strong px-3 py-2 text-[12.5px] font-mono text-text placeholder:text-faint outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft" />
              </div>
            </div>
            {grid && <p className="text-[12.5px] text-muted">{grid.length} lines read from {fileName}.</p>}
            <div className="flex justify-end">
              <Button disabled={!grid || !projectKey || !project.data} loading={!!projectKey && project.isPending}
                onClick={() => { setMapping(guessAll(headers, stages)); setStep('map'); }}>Next<ArrowRight className="size-4" /></Button>
            </div>
          </div>
        </Card>
      )}

      {step === 'map' && grid && (
        <Card>
          <CardHeader title="Map columns" description="Tell Muster what each column holds. Person columns may list several names (“Ali, Sara”). Status columns mark a stage as passed when they say Done, Pass, Sent to QA …" />
          <div className="px-5 pb-4 flex flex-wrap items-end gap-4">
            <Field label="Header row" htmlFor="imp-header">
              <Select id="imp-header" value={headerRow} onChange={(e) => { const r = Number(e.target.value); setHeaderRow(r); setMapping(guessAll(grid[r] ?? [], stages)); }} className="w-auto!">
                {grid.slice(0, 10).map((r, i) => <option key={i} value={i}>Row {i + 1}: {r.filter(Boolean).slice(0, 3).join(' · ').slice(0, 50)}</option>)}
              </Select>
            </Field>
            <label className="flex items-center gap-2 text-[13px] h-10 cursor-pointer">
              <input type="checkbox" checked={sectionRows} onChange={(e) => setSectionRows(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
              Rows with only the first column filled are section names (bold group rows)
            </label>
          </div>
          <div className="overflow-x-auto border-t border-border">
            <table className="w-full text-[13px]">
              <thead><tr className="text-faint text-[11.5px] uppercase tracking-wider border-b border-border text-left">
                <th className="font-medium pl-5 pr-3 py-2.5">Column</th><th className="font-medium px-3 py-2.5">Sample</th><th className="font-medium px-3 py-2.5 pr-5 w-72">Muster field</th>
              </tr></thead>
              <tbody className="divide-y divide-border">
                {headers.map((hd, j) => {
                  const sample = built.rows.map((r) => (grid[r.line - 1]?.[j] ?? '').trim()).filter(Boolean).slice(0, 3);
                  return (
                    <tr key={j}>
                      <td className="pl-5 pr-3 py-2 font-medium whitespace-nowrap">{hd || <span className="text-faint">Column {j + 1}</span>}</td>
                      <td className="px-3 py-2 text-muted truncate max-w-72">{sample.join(' · ') || <span className="text-faint">empty</span>}</td>
                      <td className="px-3 py-2 pr-5">
                        <Select aria-label={`Field for ${hd || `column ${j + 1}`}`} value={mapping[j] ?? ''} className="h-8 text-[13px]"
                          onChange={(e) => setMapping((m) => { const n = [...m]; n[j] = e.target.value as Mapping; return n; })}>
                          <option value="">Ignore</option>
                          <optgroup label="Task">{FIELDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</optgroup>
                          <optgroup label="Who does a stage">{stages.filter((s) => s.kind !== 'done').map((s) => <option key={s.id} value={`assignee:${s.id}`}>Assignee · {s.name}</option>)}</optgroup>
                          <optgroup label="Stage status">{stages.filter((s) => s.kind !== 'done').map((s) => <option key={s.id} value={`passed:${s.id}`}>Status · {s.name}</option>)}</optgroup>
                        </Select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-border">
            <p className="text-[12.5px] text-muted">{built.rows.length} task rows{built.sections ? `, ${built.sections} section rows` : ''}.
              {!mapping.includes('title') && <span className="text-warning"> Map a column to “Task title”.</span>}
              {built.rows.length > MAX_ROWS && <span className="text-danger"> At most {MAX_ROWS} rows per import — split the file.</span>}</p>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setStep('upload')}><ArrowLeft className="size-4" />Back</Button>
              <Button disabled={!mapping.includes('title') || !built.rows.length || built.rows.length > MAX_ROWS} onClick={() => setStep('preview')}>Preview<ArrowRight className="size-4" /></Button>
            </div>
          </div>
        </Card>
      )}

      {(step === 'preview' || step === 'done') && (
        <Preview slug={slug} projectKey={projectKey} stages={stages} rows={built.rows} done={step === 'done'} onBack={() => setStep('map')} onDone={() => setStep('done')}
          onRestart={() => { setGrid(null); setFileName(''); setStep('upload'); }} />
      )}
    </div>
  );
}

const STATUS_OPTIONS = [['open', 'Open (in progress)'], ['done', 'Done'], ['cancelled', 'Cancelled']] as const;

function Preview({ slug, projectKey, stages, rows, done, onBack, onDone, onRestart }: {
  slug: string; projectKey: string; stages: Stage[]; rows: Row[]; done: boolean; onBack: () => void; onDone: () => void; onRestart: () => void;
}) {
  const qc = useQueryClient();
  const [nameMap, setNameMap] = useState<Record<string, string>>({});
  const [stageMap, setStageMap] = useState<Record<string, string>>({});
  const [statusMap, setStatusMap] = useState<Record<string, 'open' | 'done' | 'cancelled'>>({});
  const members = (useQuery(membersQuery(slug)).data?.members ?? []).filter((m) => m.status === 'active');
  const call = (dryRun: boolean) => unwrap(api.o[':slug'].admin.import[':projectKey'].$post({ param: { slug, projectKey }, json: { rows, dryRun, nameMap, stageMap, statusMap } }));
  const [previewId] = useState(() => Date.now()); // the rows themselves are too big for a query key
  const dry = useQuery({ queryKey: ['org', slug, 'admin', 'import-preview', projectKey, previewId], queryFn: () => call(true), staleTime: Infinity, gcTime: 0, retry: false });
  const run = useMutation({ mutationFn: () => call(false), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['org', slug] }); onDone(); } });

  if (dry.isPending) return <Card><div className="py-16 grid place-items-center"><Spinner label="Checking the rows" /></div></Card>;
  if (dry.isError) return <Card><div className="p-5 space-y-3"><Notice tone="danger">{errorMessage(dry.error)}</Notice><Button variant="ghost" onClick={onBack}><ArrowLeft className="size-4" />Back</Button></div></Card>;
  const p = dry.data;
  const u = p.unmatched;
  const left = u.names.filter((n) => !nameMap[n.key]).length + u.stages.filter((s) => !stageMap[s.key]).length + u.statuses.filter((s) => !statusMap[s.key]).length;
  const importable = p.counts.rows - p.counts.errors;

  if (done && run.data) {
    return (
      <Card>
        <div className="px-5 py-8 text-center space-y-3">
          <CheckCircle2 className="size-8 mx-auto text-success" aria-hidden />
          <p className="text-[15px] font-semibold">{run.data.imported} tasks imported into {projectKey}</p>
          <p className="text-[13px] text-muted">
            {'firstNumber' in run.data ? `${projectKey}-${run.data.firstNumber} to ${projectKey}-${run.data.lastNumber}. ` : ''}
            {p.counts.errors ? `${p.counts.errors} rows with errors were skipped. ` : ''}Recorded in the audit log.
          </p>
          <div className="flex justify-center gap-2">
            <Link to={`/o/${slug}/p/${projectKey}`} className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent-hover">Open {projectKey}</Link>
            <Button variant="secondary" onClick={onRestart}>Import another file</Button>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Preview" description="Nothing has been written yet. Check where each task will land, match any names Muster does not know, then import." />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 px-5 pb-5">
          {[['Rows', p.counts.rows, ''], ['Will import', importable, 'text-success'], ['With errors (skipped)', p.counts.errors, p.counts.errors ? 'text-danger' : ''], ['New sections', p.counts.newSections, '']].map(([l, v, c]) => (
            <div key={l as string}><p className="text-[11px] uppercase tracking-wider text-faint">{l}</p><p className={cx('text-xl font-semibold tabular-nums', c as string)}>{v}</p></div>
          ))}
        </div>
        {p.newSections.length > 0 && <p className="px-5 pb-4 -mt-2 text-[12.5px] text-muted">New sections: {p.newSections.join(', ')}</p>}
      </Card>

      {(u.names.length > 0 || u.stages.length > 0 || u.statuses.length > 0) && (
        <Card>
          <CardHeader title="Match unknown values" description="These do not match a member, stage or status. Every one needs a choice before importing." />
          <div className="px-5 pb-5 space-y-2">
            {u.names.map((n) => (
              <Matcher key={`n:${n.key}`} label={n.name} kind="Person" rows={n.rows} value={nameMap[n.key] ?? ''} onChange={(v) => setNameMap({ ...nameMap, [n.key]: v })}>
                <option value="">Choose a member…</option>
                <option value="skip">Skip — leave unassigned</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
              </Matcher>
            ))}
            {u.stages.map((s) => (
              <Matcher key={`s:${s.key}`} label={s.value} kind="Stage" rows={s.rows} value={stageMap[s.key] ?? ''} onChange={(v) => setStageMap({ ...stageMap, [s.key]: v })}>
                <option value="">Choose a stage…</option>
                {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
              </Matcher>
            ))}
            {u.statuses.map((s) => (
              <Matcher key={`t:${s.key}`} label={s.value} kind="Status" rows={s.rows} value={statusMap[s.key] ?? ''} onChange={(v) => setStatusMap({ ...statusMap, [s.key]: v as 'open' })}>
                <option value="">Choose a status…</option>
                {STATUS_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Matcher>
            ))}
          </div>
        </Card>
      )}

      <Card>
        <div className="overflow-x-auto max-h-[480px]">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 bg-surface-1"><tr className="text-faint text-[11.5px] uppercase tracking-wider border-b border-border text-left">
              <th className="font-medium pl-5 pr-3 py-2.5">Line</th><th className="font-medium px-3 py-2.5">Task</th><th className="font-medium px-3 py-2.5">Section</th>
              <th className="font-medium px-3 py-2.5">Stage</th><th className="font-medium px-3 py-2.5">People</th><th className="font-medium px-3 py-2.5 pr-5">Notes</th>
            </tr></thead>
            <tbody className="divide-y divide-border">
              {p.rows.slice(0, 300).map((r) => (
                <tr key={r.line} className={cx(r.errors.length ? 'bg-danger-soft' : r.warnings.length ? 'bg-warning-soft/50' : '')}>
                  <td className="pl-5 pr-3 py-2 tabular-nums text-faint">{r.line}</td>
                  <td className="px-3 py-2 max-w-72 truncate">{r.title || <span className="text-faint">—</span>}</td>
                  <td className="px-3 py-2 text-muted whitespace-nowrap">{r.section ?? '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{r.stage}{r.status !== 'open' && <Badge tone={r.status === 'done' ? 'success' : 'neutral'} className="ml-1.5">{r.status === 'done' ? 'Done' : 'Cancelled'}</Badge>}</td>
                  <td className="px-3 py-2 tabular-nums text-muted">{r.assignees || '—'}</td>
                  <td className="px-3 py-2 pr-5 text-[12.5px]">
                    {r.errors.map((e) => <p key={e} className="text-danger flex items-center gap-1"><TriangleAlert className="size-3.5 shrink-0" aria-hidden />Skipped: {e}</p>)}
                    {r.warnings.map((w) => <p key={w} className="text-warning">{w}</p>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {p.rows.length > 300 && <p className="px-5 py-2 text-[12px] text-faint">Showing the first 300 of {p.rows.length} rows.</p>}
        </div>
      </Card>

      {run.isError && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {left > 0 && <p className="text-[13px] text-warning mr-auto">{left} value{left === 1 ? '' : 's'} still to match.</p>}
        <Button variant="ghost" onClick={onBack}><ArrowLeft className="size-4" />Back to mapping</Button>
        <Button onClick={() => run.mutate()} loading={run.isPending} disabled={left > 0 || importable === 0}>
          <FileSpreadsheet className="size-4" />Import {importable} task{importable === 1 ? '' : 's'}
        </Button>
      </div>
    </div>
  );
}

function Matcher({ label, kind, rows, value, onChange, children }: { label: string; kind: string; rows: number; value: string; onChange: (v: string) => void; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="min-w-48 flex-1 text-[13px]"><Badge tone="neutral" className="mr-2">{kind}</Badge><span className="font-medium">“{label}”</span> <span className="text-faint">· {rows} row{rows === 1 ? '' : 's'}</span></span>
      <Select aria-label={`Match for ${label}`} value={value} onChange={(e) => onChange(e.target.value)} className={cx('w-64! h-8 text-[13px]', !value && 'border-warning/60!')}>{children}</Select>
    </div>
  );
}
