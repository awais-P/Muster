// FR-14.2: searchable, append-only audit log for Owners and Admins.
import { Fragment, useEffect, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Download, ScrollText, Search } from 'lucide-react';
import { api, errorMessage, unwrap } from '../../lib/api';
import { membersQuery } from '../../lib/queries';
import { csvCell } from '../../lib/tz';
import { Button, Card, cx, EmptyState, Input, Notice, Select, Spinner } from '../ui';

const ENTITY_TYPES = ['member', 'team', 'org', 'invitation', 'project', 'task', 'time', 'bug', 'room', 'attendance'] as const;
const NAMED: Record<string, string> = {
  'org.settings_changed': 'Settings changed', 'org.exported': 'Data exported', 'org.ownership_transferred': 'Ownership transferred',
  'member.erased': 'Personal data removed', 'project.imported': 'Tasks imported', 'time.week_reopened': 'Week reopened',
  'task.duties_override': 'Separation of duties overridden', 'dashboard.denied': 'Dashboard access denied',
};
/** "member.role_changed" → "Member · role changed". */
export const actionLabel = (a: string) => {
  if (NAMED[a]) return NAMED[a];
  const [entity = '', verb = ''] = a.split('.');
  return `${entity.charAt(0).toUpperCase()}${entity.slice(1)} · ${verb.replace(/_/g, ' ')}`;
};
const when = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

type Filters = { q?: string; action?: string; actorId?: string; entityType?: string; from?: string; to?: string };

export function AuditLog({ slug }: { slug: string }) {
  const [f, setF] = useState<Filters>({});
  const [text, setText] = useState('');
  // Search as you type, once typing pauses.
  useEffect(() => { const t = setTimeout(() => setF((x) => ({ ...x, q: text.trim() || undefined })), 300); return () => clearTimeout(t); }, [text]);
  const members = useQuery(membersQuery(slug)).data?.members ?? [];
  const query = Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as Filters;
  const list = useInfiniteQuery({
    queryKey: ['org', slug, 'admin', 'audit', query],
    queryFn: ({ pageParam }) => unwrap(api.o[':slug'].admin.audit.$get({ param: { slug }, query: { ...query, ...(pageParam ? { before: String(pageParam) } : {}) } })),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.more ? last.entries.at(-1)?.id : undefined),
    placeholderData: (prev) => prev,
  });
  const [actions, setActions] = useState<string[]>([]);
  const firstActions = list.data?.pages[0]?.actions;
  useEffect(() => { if (firstActions && !f.action) setActions(firstActions); }, [firstActions, f.action]);
  const rows = list.data?.pages.flatMap((p) => p.entries) ?? [];
  const [open, setOpen] = useState<Set<number>>(new Set());
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value || undefined });

  function csv() {
    const head = ['Time', 'Actor', 'Action', 'Entity type', 'Entity id', 'Changes'];
    const lines = rows.map((r) => [new Date(r.createdAt as unknown as string).toISOString(), r.actorName ?? 'System', r.action, r.entityType, r.entityId, r.changes ? JSON.stringify(r.changes) : ''].map(csvCell).join(','));
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([[head.map(csvCell).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' })), download: `audit-log-${slug}.csv` });
    a.click(); URL.revokeObjectURL(a.href);
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 px-5 py-3.5 border-b border-border">
        <div className="relative flex-1 min-w-52">
          <Search className="size-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" aria-hidden />
          <Input aria-label="Search the audit log" placeholder="Search actions and details" value={text} onChange={(e) => setText(e.target.value)} className="h-8 pl-8 text-[13px]" />
        </div>
        <Select aria-label="Action" value={f.action ?? ''} onChange={set('action')} className="w-auto! h-8 text-[13px] max-w-52">
          <option value="">All actions</option>
          {actions.map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}
        </Select>
        <Select aria-label="Who" value={f.actorId ?? ''} onChange={set('actorId')} className="w-auto! h-8 text-[13px] max-w-44">
          <option value="">Anyone</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.fullName}{m.status === 'left' ? ' (left)' : ''}</option>)}
        </Select>
        <Select aria-label="Entity type" value={f.entityType ?? ''} onChange={set('entityType')} className="w-auto! h-8 text-[13px]">
          <option value="">Any type</option>
          {ENTITY_TYPES.map((t) => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
        </Select>
        <Input type="date" aria-label="From" value={f.from ?? ''} max={f.to} onChange={set('from')} className="w-auto! h-8 text-[13px]" />
        <span className="text-faint">–</span>
        <Input type="date" aria-label="To" value={f.to ?? ''} min={f.from} onChange={set('to')} className="w-auto! h-8 text-[13px]" />
        <button onClick={csv} disabled={!rows.length} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] text-muted hover:text-text hover:bg-surface-3 disabled:opacity-50 cursor-pointer">
          <Download className="size-4" />Export CSV
        </button>
      </div>

      {list.isPending ? <div className="py-16 grid place-items-center"><Spinner /></div>
        : list.isError ? <div className="p-5"><Notice tone="danger">{errorMessage(list.error)}</Notice></div>
        : !rows.length ? <EmptyState icon={<ScrollText className="size-5" />} title="Nothing found">Try fewer filters or another search.</EmptyState>
        : (
          <div className="overflow-x-auto">
            <table className={cx('w-full text-[13px]', list.isFetching && !list.isFetchingNextPage && 'opacity-70')}>
              <thead><tr className="text-faint text-[11.5px] uppercase tracking-wider border-b border-border text-left">
                <th className="font-medium pl-5 pr-3 py-2.5 w-8"><span className="sr-only">Details</span></th>
                <th className="font-medium px-3 py-2.5">When</th><th className="font-medium px-3 py-2.5">Who</th>
                <th className="font-medium px-3 py-2.5">Action</th><th className="font-medium px-3 py-2.5 pr-5">On</th>
              </tr></thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => {
                  const isOpen = open.has(r.id);
                  const has = !!r.changes && Object.keys(r.changes).length > 0;
                  return (
                    <Fragment key={r.id}>
                      <tr className="hover:bg-surface-2">
                        <td className="pl-5 pr-1 py-2">
                          {has && (
                            <button aria-expanded={isOpen} aria-label={isOpen ? 'Hide details' : 'Show details'} className="grid place-items-center size-6 rounded-md text-faint hover:text-text hover:bg-surface-3 cursor-pointer"
                              onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })}>
                              {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                            </button>
                          )}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap tabular-nums text-muted">{when.format(new Date(r.createdAt as unknown as string))}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{r.actorName ?? <span className="text-faint">System</span>}</td>
                        <td className="px-3 py-2"><span className="font-medium">{actionLabel(r.action)}</span> <span className="text-faint text-[11.5px] font-mono">{r.action}</span></td>
                        <td className="px-3 py-2 pr-5 whitespace-nowrap text-muted">{r.entityType} <span className="font-mono text-[11.5px] text-faint" title={r.entityId}>{r.entityId.slice(-8)}</span></td>
                      </tr>
                      {isOpen && has && (
                        <tr className="bg-surface-2/60">
                          <td />
                          <td colSpan={4} className="px-3 pr-5 pb-3 pt-1">
                            <pre className="text-[12px] font-mono text-muted whitespace-pre-wrap break-all bg-bg/60 border border-border rounded-lg p-3 max-h-72 overflow-auto">{JSON.stringify(r.changes, null, 2)}</pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-border">
        <p className="text-[11.5px] text-faint">Append-only: entries can never be edited or deleted. The CSV holds the {rows.length} entries loaded here.</p>
        {list.hasNextPage && <Button size="sm" variant="secondary" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load more</Button>}
      </div>
    </Card>
  );
}
