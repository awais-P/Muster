// FR-14.4 export (Owner) and FR-14.5 retention + removing a former member's personal data (Owner/Admin).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileJson, ShieldAlert, UserX } from 'lucide-react';
import { api, ApiError, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { Dialog } from '../overlays';
import { Badge, Button, Card, CardHeader, Field, Input, Notice, Select, Spinner } from '../ui';
import { useSaveSettings, type OrgSettingsView } from './GeneralSettings';

/** Same list as EXPORT_TABLES in packages/shared/src/admin.ts (kept here: the browser bundle never imports zod schemas). */
const TABLES = [
  'organization', 'members', 'teams', 'team_members', 'pipelines', 'pipeline_stages', 'projects', 'sections', 'tasks', 'task_assignments',
  'task_transitions', 'task_comments', 'bug_reports', 'time_entries', 'time_requests', 'timesheets', 'work_sessions', 'work_breaks',
  'holidays', 'rooms', 'room_members', 'room_attendance', 'activity_log',
] as const;
type Table = (typeof TABLES)[number];
const tableLabel = (t: string) => t.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Downloads through the typed client (bearer token + refresh), then saves the body as a file. */
async function download(slug: string, query: { format: 'json' | 'csv'; table?: Table }) {
  let res: Response;
  try {
    res = await api.o[':slug'].admin.export.$get({ param: { slug }, query });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    throw new ApiError(res.status, body?.error?.code ?? `HTTP_${res.status}`, body?.error?.message ?? 'Export failed');
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `muster-export.${query.format}`;
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function DataTab({ slug, settings, isOwner }: { slug: string; settings: OrgSettingsView; isOwner: boolean }) {
  return (
    <div className="space-y-6">
      <Retention slug={slug} months={settings.retentionMonths} />
      <Export slug={slug} isOwner={isOwner} />
      <FormerMembers slug={slug} />
    </div>
  );
}

function Retention({ slug, months }: { slug: string; months: number }) {
  const [v, setV] = useState(String(months));
  const save = useSaveSettings(slug);
  const n = Number(v);
  const ok = Number.isInteger(n) && n >= 3 && n <= 60;
  const fe = fieldErrors(save.error);
  return (
    <Card>
      <CardHeader title="Data retention" description="Workday (clock-in, breaks) and room attendance logs older than this are deleted automatically every hour." />
      <form className="flex flex-wrap items-end gap-3 px-5 pb-5" onSubmit={(e) => { e.preventDefault(); if (ok && n !== months) save.mutate({ retentionMonths: n }); }}>
        <Field label="Keep for (months)" htmlFor="ret-months" error={fe.retentionMonths ?? (!ok ? '3–60 months' : undefined)}>
          <Input id="ret-months" type="number" min={3} max={60} value={v} onChange={(e) => setV(e.target.value)} className="w-32" invalid={!ok} />
        </Field>
        <Button type="submit" variant="secondary" loading={save.isPending} disabled={!ok || n === months}>Save</Button>
        <p className="basis-full text-[12.5px] text-faint">Tasks, time totals, scores and the audit log are kept. Default 12 months.</p>
      </form>
    </Card>
  );
}

function Export({ slug, isOwner }: { slug: string; isOwner: boolean }) {
  const [table, setTable] = useState<Table>('tasks');
  const run = useMutation({ mutationFn: (q: { format: 'json' | 'csv'; table?: Table }) => download(slug, q) });
  return (
    <Card>
      <CardHeader title="Export organization data" description="Everything as one JSON file, or one table as CSV. Passwords, sign-in sessions and invitation links are never included." />
      <div className="px-5 pb-5 space-y-3">
        {!isOwner ? <Notice>Only the Owner can export organization data.</Notice> : (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={() => run.mutate({ format: 'json' })} loading={run.isPending && run.variables?.format === 'json'} disabled={run.isPending}>
              <FileJson className="size-4" />Download everything (JSON)
            </Button>
            <span className="text-faint text-[13px] px-1">or</span>
            <Select aria-label="Table" value={table} onChange={(e) => setTable(e.target.value as Table)} className="w-auto! h-9 text-[13px]">
              {TABLES.map((t) => <option key={t} value={t}>{tableLabel(t)}</option>)}
            </Select>
            <Button type="button" variant="secondary" onClick={() => run.mutate({ format: 'csv', table })} loading={run.isPending && run.variables?.format === 'csv'} disabled={run.isPending}>
              <Download className="size-4" />CSV
            </Button>
          </div>
        )}
        {run.isError && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
        {isOwner && <p className="text-[12.5px] text-faint">One download per minute. Each export is recorded in the audit log.</p>}
      </div>
    </Card>
  );
}

function FormerMembers({ slug }: { slug: string }) {
  const q = useQuery({ queryKey: ['org', slug, 'admin', 'former'], queryFn: () => unwrap(api.o[':slug'].admin.members.former.$get({ param: { slug } })) });
  const [erasing, setErasing] = useState<{ id: string; fullName: string } | null>(null);
  const list = q.data?.members ?? [];
  return (
    <Card>
      <CardHeader title="Remove a former member’s personal data" description="For people who have left. Their work stays (tasks, stage passes, bugs, time totals); their workday and room logs, notifications, status and notes are deleted." />
      {q.isPending ? <div className="py-8 grid place-items-center"><Spinner /></div>
        : q.isError ? <div className="px-5 pb-5"><Notice tone="danger">{errorMessage(q.error)}</Notice></div>
        : !list.length ? <p className="px-5 pb-5 text-[13px] text-faint">Nobody has left the organization. Remove someone on the Members page first.</p>
        : (
          <ul className="divide-y divide-border border-t border-border">
            {list.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-[13px]">
                <span className="flex-1 min-w-40"><span className="font-medium">{m.fullName}</span>{m.erasedAt ? null : <span className="text-faint"> · {m.email}</span>}</span>
                {m.erasedAt
                  ? <Badge tone="neutral">Removed {formatDate(m.erasedAt as unknown as string)}</Badge>
                  : <Button size="sm" variant="danger" onClick={() => setErasing(m)}><UserX className="size-3.5" />Remove personal data</Button>}
              </li>
            ))}
          </ul>
        )}
      {erasing && <EraseDialog slug={slug} member={erasing} onClose={() => setErasing(null)} />}
    </Card>
  );
}

function EraseDialog({ slug, member, onClose }: { slug: string; member: { id: string; fullName: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const run = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].admin.members[':id'].erase.$post({ param: { slug, id: member.id }, json: { confirmName: name } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['org', slug] }); onClose(); },
  });
  const fe = fieldErrors(run.error);
  const matches = name.trim().toLowerCase().replace(/\s+/g, ' ') === member.fullName.trim().toLowerCase().replace(/\s+/g, ' ');
  return (
    <Dialog open onClose={onClose} title={`Remove ${member.fullName}’s personal data`} description="This cannot be undone.">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (matches) run.mutate(); }}>
        <Notice tone="warning">
          <span className="flex items-start gap-1.5"><ShieldAlert className="size-4 shrink-0 mt-0.5" aria-hidden />
            Deletes their workdays, breaks and room visits, notifications and preferences, status and time-entry notes. If they are in no other organization,
            their account becomes “Former member” and can no longer sign in. Tasks, assignments, bugs and time totals stay.</span>
        </Notice>
        <Field label={`Type “${member.fullName}” to confirm`} htmlFor="erase-name" error={fe.confirmName}>
          <Input id="erase-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" invalid={!!fe.confirmName} />
        </Field>
        {run.isError && !fe.confirmName && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" loading={run.isPending} disabled={!matches}>Remove personal data</Button>
        </div>
      </form>
    </Dialog>
  );
}
