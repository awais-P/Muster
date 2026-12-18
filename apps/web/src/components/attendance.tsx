// Module 10 — the clock-in widget (sidebar). Times come from the server clock.
import { useEffect, useState } from 'react';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Coffee, LogIn, LogOut } from 'lucide-react';
import { api, errorMessage, unwrap } from '../lib/api';
import { cx } from './ui';

export const attendanceMeQuery = (slug: string) => queryOptions({
  queryKey: ['org', slug, 'attendance', 'me'],
  queryFn: () => unwrap(api.o[':slug'].attendance.me.$get({ param: { slug } })),
  staleTime: 60_000,
  refetchInterval: 5 * 60_000,
});

export const timeOf = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—');

export function ClockWidget({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const q = useQuery(attendanceMeQuery(slug));
  const [sure, setSure] = useState(false);
  useEffect(() => { if (!sure) return; const t = setTimeout(() => setSure(false), 4000); return () => clearTimeout(t); }, [sure]);
  const done = () => { void qc.invalidateQueries({ queryKey: ['org', slug, 'attendance'] }); void qc.invalidateQueries({ queryKey: ['org', slug, 'timer'] }); };
  const p = { param: { slug } };
  const act = useMutation({
    mutationFn: async (what: 'in' | 'out' | 'break' | 'back'): Promise<unknown> =>
      what === 'in' ? unwrap(api.o[':slug'].attendance['clock-in'].$post(p))
        : what === 'out' ? unwrap(api.o[':slug'].attendance['clock-out'].$post(p))
        : what === 'break' ? unwrap(api.o[':slug'].attendance.breaks.start.$post({ ...p, json: {} }))
        : unwrap(api.o[':slug'].attendance.breaks.end.$post(p)),
    onSuccess: done,
    onError: done,
  });
  if (!q.data) return null;
  const open = q.data.open;
  const today = q.data.today;
  const btn = 'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[12px] font-medium cursor-pointer disabled:opacity-50';

  return (
    <div className="rounded-lg border border-border bg-surface-2/60 px-2.5 py-2 text-[12px]">
      {open ? (
        <div className="flex items-center gap-2">
          <span className={cx('size-2 rounded-full', open.onBreak ? 'bg-warning' : 'bg-success')} aria-hidden />
          <span className="flex-1 min-w-0 truncate">
            {open.onBreak ? <span className="text-warning">On a break</span> : <>In since <span className="tabular-nums">{timeOf(open.clockInAt)}</span></>}
            {open.lateMinutes > 0 && <span className="text-warning"> · {open.lateMinutes}m late</span>}
          </span>
          <button className={cx(btn, 'text-muted hover:text-text hover:bg-surface-3')} disabled={act.isPending} onClick={() => act.mutate(open.onBreak ? 'back' : 'break')}
            title={open.onBreak ? 'End break' : 'Take a break (pauses your timer)'} aria-label={open.onBreak ? 'End break' : 'Take a break'}>
            <Coffee className="size-3.5" />{open.onBreak ? 'Back' : ''}
          </button>
          <button className={cx(btn, sure ? 'bg-danger text-white' : 'text-muted hover:text-danger hover:bg-danger-soft')} disabled={act.isPending}
            onClick={() => { if (sure) { setSure(false); act.mutate('out'); } else setSure(true); }}
            title="Clock out (stops your timer and leaves your room)" aria-label={sure ? 'Confirm clock out' : 'Clock out'}>
            <LogOut className="size-3.5" />{sure ? 'Clock out?' : ''}
          </button>
        </div>
      ) : today.clockOutAt ? (
        <p className="text-muted">Clocked out at <span className="tabular-nums">{timeOf(today.clockOutAt)}</span> · {Math.round(today.workedSeconds / 360) / 10}h today</p>
      ) : (
        <div className="flex items-center gap-2">
          <span className="flex-1 text-muted">{today.status === 'holiday' ? `Holiday: ${today.holiday}` : today.status === 'off' ? 'Day off' : 'Not clocked in'}</span>
          <button className={cx(btn, 'bg-accent text-white hover:bg-accent/90')} disabled={act.isPending} onClick={() => act.mutate('in')}>
            <LogIn className="size-3.5" />Clock in
          </button>
        </div>
      )}
      {act.isError && <p className="text-danger mt-1">{errorMessage(act.error)}</p>}
    </div>
  );
}
