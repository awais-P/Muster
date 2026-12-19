// Module 12 — bell, inbox and preferences (FR-12.2, 12.4). The badge is one tiny count query kept fresh by the
// socket "notification:new" event (lib/realtime.ts); the list loads only when the bell is opened.
import { useState } from 'react';
import { Link } from 'react-router';
import { queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck, Lock, Settings2 } from 'lucide-react';
import { NOTIFICATION_LABEL, type NotificationType } from '@muster/shared/client';
import { api, errorMessage, unwrap } from '../lib/api';
import { relativeTime } from '../lib/format';
import { Dialog, Menu } from './overlays';
import { Button, cx, Spinner } from './ui';

const fetchPage = (slug: string, before?: string) =>
  unwrap(api.o[':slug'].notifications.$get({ param: { slug }, query: before ? { before } : {} }));
type Note = Awaited<ReturnType<typeof fetchPage>>['notifications'][number];

export const unreadQuery = (slug: string) => queryOptions({
  queryKey: ['org', slug, 'notifications', 'unread'],
  queryFn: () => unwrap(api.o[':slug'].notifications.unread.$get({ param: { slug } })),
  staleTime: 30_000,
  refetchInterval: 90_000, // safety net next to the live push
});

const p = (n: Note) => n.payload as Record<string, string | boolean | undefined>;
const timeRange = (a?: unknown, b?: unknown) => {
  if (typeof a !== 'string' || typeof b !== 'string') return '';
  const d = new Date(a), e = new Date(b);
  const day = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const t = (x: Date) => x.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${t(d)}–${t(e)}`;
};

/** Plain-language line and detail for each notification type. */
export function describe(n: Note): { title: string; detail?: string } {
  const who = n.actorName ?? 'Someone', d = p(n), key = d.key ?? '';
  switch (n.type as NotificationType) {
    case 'task_assigned':
      if (d.reopened) return { title: `${who} reopened ${key}. It is with you in ${d.stage}.`, detail: d.reason as string ?? d.title as string };
      if (d.now === false) return { title: `${who} put you on ${key} for ${d.stage}`, detail: `${d.title} · you are up when it reaches ${d.stage}` };
      return { title: `${key} is ready for you in ${d.stage}`, detail: d.title as string };
    case 'task_sent_back': return { title: `${who} sent ${key} back to ${d.stage}`, detail: (d.reason as string) ?? (d.title as string) };
    case 'mention': return { title: `${who} mentioned you on ${key}`, detail: d.excerpt as string };
    case 'bug_assigned': return { title: `${who} gave you ${key} to fix`, detail: `${d.title}${d.taskKey ? ` · on ${d.taskKey}` : ''}` };
    case 'bug_fixed': return { title: `${who} fixed ${key}. Please verify it.`, detail: d.title as string };
    case 'bug_verified': return { title: `${who} verified your fix for ${key}`, detail: d.title as string };
    case 'bug_reopened': return { title: `${who} reopened ${key}`, detail: (d.reason as string) ?? (d.title as string) };
    case 'time_request_new': return { title: d.kind === 'task_time' ? `${who} asked for time to be added` : `${who} asked for a workday fix`, detail: timeRange(d.start, d.end) };
    case 'time_request_reviewed': return { title: `${who} ${d.status} your ${d.kind === 'task_time' ? 'time request' : 'workday fix'}`, detail: (d.note as string) ?? timeRange(d.start, d.end) };
    case 'timesheet_submitted': return { title: `${who} submitted the week of ${d.week}`, detail: 'Ready for your review' };
    case 'timesheet_reviewed': return { title: `${who} ${d.status} your week of ${d.week}`, detail: d.note as string };
    case 'role_changed': return { title: `${who} changed your role to ${d.to}`, detail: `It was ${d.from}` };
    default: return { title: 'Something changed' };
  }
}

/** Where a notification leads. */
function hrefOf(slug: string, n: Note) {
  const base = `/o/${slug}`, d = p(n);
  switch (n.entityType) {
    case 'task': return d.projectKey ? `${base}/p/${d.projectKey}?task=${n.entityId}` : `${base}/my-tasks`;
    case 'bug': return `${base}/bugs?bug=${n.entityId}`;
    case 'time_request': case 'timesheet': return `${base}/time`;
    default: return `${base}/account`;
  }
}

export function NotificationBell({ slug, align = 'left' }: { slug: string; align?: 'left' | 'right' }) {
  const [prefs, setPrefs] = useState(false);
  const unread = useQuery(unreadQuery(slug)).data?.unread ?? 0;
  return (
    <>
      <Menu align={align} className="w-[min(380px,calc(100vw-24px))] p-0 overflow-hidden" trigger={({ open, toggle, id }) => (
        <button onClick={toggle} aria-expanded={open} aria-controls={id} aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
          className={cx('relative grid place-items-center size-9 shrink-0 rounded-lg text-muted hover:text-text hover:bg-surface-3 cursor-pointer', open && 'bg-surface-3 text-text')}>
          <Bell className="size-4.5" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-4.5 h-4.5 px-1 rounded-full bg-accent text-[10.5px] font-semibold leading-4.5 text-white text-center tabular-nums ring-2 ring-surface-1">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
      )}>
        {(close) => <Inbox slug={slug} unread={unread} close={close} openPrefs={() => { close(); setPrefs(true); }} />}
      </Menu>
      {prefs && <PrefsDialog slug={slug} onClose={() => setPrefs(false)} />}
    </>
  );
}

function Inbox({ slug, unread, close, openPrefs }: { slug: string; unread: number; close: () => void; openPrefs: () => void }) {
  const qc = useQueryClient();
  const list = useInfiniteQuery({
    queryKey: ['org', slug, 'notifications', 'list'],
    queryFn: ({ pageParam }) => fetchPage(slug, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.more ? last.notifications.at(-1)?.at : undefined),
    staleTime: 0,
  });
  const read = useMutation({
    mutationFn: (body: { ids?: string[]; all?: boolean }) => unwrap(api.o[':slug'].notifications.read.$post({ param: { slug }, json: body })),
    onSuccess: (r, body) => {
      qc.setQueryData(['org', slug, 'notifications', 'unread'], { unread: r.unread });
      const now = new Date().toISOString();
      qc.setQueryData(['org', slug, 'notifications', 'list'], (old: typeof list.data) => old && ({
        ...old, pages: old.pages.map((pg) => ({ ...pg, notifications: pg.notifications.map((n) => (body.all || body.ids?.includes(n.id)) && !n.readAt ? { ...n, readAt: now } : n) })),
      }));
    },
  });
  const rows = list.data?.pages.flatMap((pg) => pg.notifications) ?? [];
  return (
    <div className="flex flex-col max-h-[min(560px,75vh)]">
      <div className="flex items-center gap-2 px-3.5 h-12 border-b border-border shrink-0">
        <h2 className="font-semibold text-[14.5px] flex-1">Notifications</h2>
        {unread > 0 && (
          <button onClick={() => read.mutate({ all: true })} className="flex items-center gap-1.5 h-7 px-2 rounded-md text-[12.5px] text-muted hover:text-text hover:bg-surface-3 cursor-pointer">
            <CheckCheck className="size-3.5" />Mark all read
          </button>
        )}
        <button onClick={openPrefs} aria-label="Notification settings" className="grid place-items-center size-7 rounded-md text-muted hover:text-text hover:bg-surface-3 cursor-pointer">
          <Settings2 className="size-4" />
        </button>
      </div>
      <div className="overflow-y-auto">
        {list.isPending ? <div className="py-10"><Spinner /></div>
          : list.isError ? <p className="p-6 text-center text-[13px] text-danger">{errorMessage(list.error)}</p>
          : !rows.length ? (
            <div className="py-12 px-6 text-center">
              <Bell className="size-6 mx-auto text-faint" />
              <p className="mt-2 text-[13.5px] text-muted">You are all caught up</p>
              <p className="text-[12.5px] text-faint">Assignments, mentions, bugs and time reviews show up here.</p>
            </div>
          ) : (
            <ul>
              {rows.map((n) => {
                const t = describe(n);
                return (
                  <li key={n.id}>
                    <Link to={hrefOf(slug, n)} role="menuitem"
                      onClick={() => { if (!n.readAt) read.mutate({ ids: [n.id] }); close(); }}
                      className={cx('flex gap-3 px-3.5 py-2.5 border-b border-border/60 hover:bg-surface-3', !n.readAt && 'bg-accent-soft/40')}>
                      <span aria-hidden className={cx('mt-1.5 size-2 rounded-full shrink-0', n.readAt ? 'bg-transparent' : 'bg-accent')} />
                      <span className="min-w-0 flex-1">
                        <span className={cx('block text-[13.5px] leading-snug', n.readAt ? 'text-muted' : 'text-text font-medium')}>{t.title}</span>
                        {t.detail && <span className="block mt-0.5 text-[12.5px] text-faint truncate">{t.detail}</span>}
                        <span className="block mt-0.5 text-[11.5px] text-faint">{relativeTime(n.at)}{!n.readAt && <span className="sr-only"> · unread</span>}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        {list.hasNextPage && (
          <div className="p-2"><Button variant="ghost" size="sm" className="w-full" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Show older</Button></div>
        )}
      </div>
    </div>
  );
}

function PrefsDialog({ slug, onClose }: { slug: string; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ['org', slug, 'notifications', 'prefs'];
  const q = useQuery({ queryKey: key, queryFn: () => unwrap(api.o[':slug'].notifications.prefs.$get({ param: { slug } })) });
  const save = useMutation({
    mutationFn: (v: { type: NotificationType; inApp: boolean; email: boolean }) => unwrap(api.o[':slug'].notifications.prefs.$put({ param: { slug }, json: v })),
    onMutate: (v) => qc.setQueryData(key, (old: typeof q.data) => old && ({ ...old, prefs: old.prefs.map((x) => (x.type === v.type ? { ...x, ...v } : x)) })),
    onError: () => qc.invalidateQueries({ queryKey: key }),
  });
  return (
    <Dialog open onClose={onClose} title="Notification settings" description="Choose what shows up in your bell. While Do not disturb is on, notifications wait until it ends, except urgent task assignments." width={500}>
      {q.isPending ? <Spinner /> : q.isError ? <p className="text-danger text-[13px]">{errorMessage(q.error)}</p> : (
        <>
          <div className="grid grid-cols-[1fr_auto_auto] items-center gap-x-4 text-[13px]">
            <span className="text-faint text-[12px] pb-1.5">Notify me when…</span>
            <span className="text-faint text-[12px] pb-1.5 text-center">In app</span>
            <span className="text-faint text-[12px] pb-1.5 text-center">Email</span>
            {q.data.prefs.map((x) => (
              <div key={x.type} className="contents">
                <span className="py-2 border-t border-border">{NOTIFICATION_LABEL[x.type as NotificationType]}</span>
                <span className="py-2 border-t border-border text-center">
                  {x.locked
                    ? <span title="Always on, so work never gets stuck" className="inline-flex items-center gap-1 text-faint text-[12px]"><Lock className="size-3" />Always</span>
                    : <input type="checkbox" className="size-4 accent-[var(--color-accent)] cursor-pointer" checked={x.inApp} aria-label={`In app: ${NOTIFICATION_LABEL[x.type as NotificationType]}`}
                        onChange={(e) => save.mutate({ type: x.type as NotificationType, inApp: e.target.checked, email: x.email })} />}
                </span>
                <span className="py-2 border-t border-border text-center">
                  <input type="checkbox" className="size-4 accent-[var(--color-accent)] cursor-pointer disabled:cursor-not-allowed disabled:opacity-40" checked={x.email} disabled={!q.data.emailAvailable}
                    aria-label={`Email: ${NOTIFICATION_LABEL[x.type as NotificationType]}`}
                    onChange={(e) => save.mutate({ type: x.type as NotificationType, inApp: x.inApp, email: e.target.checked })} />
                </span>
              </div>
            ))}
          </div>
          {!q.data.emailAvailable && <p className="mt-3 text-[12px] text-faint">Email digests start once this workspace has email sending set up.</p>}
          {save.isError && <p className="mt-2 text-[12.5px] text-danger">{errorMessage(save.error)}</p>}
          <div className="mt-4 flex justify-end"><Button variant="secondary" onClick={onClose}>Done</Button></div>
        </>
      )}
    </Dialog>
  );
}
