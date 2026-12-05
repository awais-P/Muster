// Module 5 — timers in the UI. One query (`['org', slug, 'timer']`) feeds the top-bar pill and every
// play/pause button, so the whole app agrees on what is running. Times come from the server clock.
import { useEffect, useState } from 'react';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, TimerReset } from 'lucide-react';
import { Link } from 'react-router';
import { api, errorMessage, unwrap } from '../lib/api';
import { Button, cx } from './ui';

const fetchTimer = (slug: string) => unwrap(api.o[':slug'].time.timer.$get({ param: { slug } }));
type TimerState = Awaited<ReturnType<typeof fetchTimer>> & { receivedAt: number };

/** Refetches every minute (catches "Still working?" and automatic stops) and when the tab regains focus. */
export const timerQuery = (slug: string) => queryOptions({
  queryKey: ['org', slug, 'timer'],
  queryFn: async (): Promise<TimerState> => ({ ...(await fetchTimer(slug)), receivedAt: Date.now() }),
  staleTime: 15_000,
  refetchInterval: 60_000,
  refetchOnWindowFocus: true,
});

export function useTimer(slug: string) {
  const qc = useQueryClient();
  const q = useQuery(timerQuery(slug));
  const apply = (s: Awaited<ReturnType<typeof fetchTimer>>) => {
    qc.setQueryData(timerQuery(slug).queryKey, { ...s, receivedAt: Date.now() });
    // Task status and tracked totals changed on the server.
    void qc.invalidateQueries({ predicate: (x) => x.queryKey[0] === 'org' && x.queryKey[1] === slug && x.queryKey[2] !== 'timer' && x.queryKey[2] !== 'members' && x.queryKey[2] !== 'teams' });
  };
  const start = useMutation({
    mutationFn: (assignmentId: string) => unwrap(api.o[':slug'].time.timer.start.$post({ param: { slug }, json: { assignmentId } })),
    onSuccess: apply,
  });
  const pause = useMutation({ mutationFn: () => unwrap(api.o[':slug'].time.timer.pause.$post({ param: { slug } })), onSuccess: apply });
  const checkin = useMutation({
    mutationFn: () => unwrap(api.o[':slug'].time.timer.checkin.$post({ param: { slug } })),
    onSuccess: (s) => qc.setQueryData(timerQuery(slug).queryKey, { ...s, receivedAt: Date.now() }),
    onError: () => void qc.invalidateQueries({ queryKey: timerQuery(slug).queryKey }),
  });
  const error = start.error ?? pause.error ?? checkin.error;
  return { state: q.data, start, pause, checkin, error: error ? errorMessage(error) : null };
}

/** Seconds since `startedAt`, corrected for the difference between this device's clock and the server's. */
function useElapsed(state: TimerState | undefined) {
  const [, tick] = useState(0);
  const running = !!state?.entry;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  if (!state?.entry) return 0;
  const skew = Date.parse(state.serverNow) - state.receivedAt;
  return Math.max(0, Math.floor((Date.now() + skew - Date.parse(state.entry.startedAt as unknown as string)) / 1000));
}

export const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
};
export const hm = (s: number | null | undefined) => {
  if (!s) return '0m';
  if (s < 60) return '<1m';
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
};

/** Sidebar / top-bar pill: what is running, for how long, plus the "Still working?" question. */
export function TimerPill({ slug, compact }: { slug: string; compact?: boolean }) {
  const { state, pause, checkin, error } = useTimer(slug);
  const elapsed = useElapsed(state);
  if (!state) return null;
  const e = state.entry;
  if (!e) {
    if (compact) return null;
    return (
      <div className="flex items-center gap-2 h-9 px-2.5 rounded-lg text-[12.5px] text-faint">
        <TimerReset className="size-4" />
        <span className="flex-1">No timer running</span>
        <span className="tabular-nums" title="Tracked today">{hm(state.todaySeconds)}</span>
      </div>
    );
  }
  const href = `/o/${slug}/p/${e.projectKey}?task=${e.taskId}`;
  return (
    <div className={cx('rounded-lg border', e.promptedAt ? 'border-warning/40 bg-warning-soft' : 'border-accent/30 bg-accent-soft')}>
      <div className="flex items-center gap-2 h-9 pl-2.5 pr-1">
        <span className="relative flex size-2 shrink-0" aria-hidden>
          <span className="absolute inset-0 rounded-full bg-success animate-ping opacity-60" />
          <span className="relative size-2 rounded-full bg-success" />
        </span>
        <Link to={href} className="min-w-0 flex-1 truncate text-[12.5px] hover:underline" title={e.title}>
          <span className="font-mono text-accent-text">{e.projectKey}-{e.number}</span>
          {!compact && <span className="text-muted"> · {e.stageName ?? e.title}</span>}
        </Link>
        <span className="font-mono tabular-nums text-[13px] font-medium" aria-label="Time on this task">{clock(elapsed)}</span>
        <button onClick={() => pause.mutate()} disabled={pause.isPending} aria-label="Pause timer"
          className="grid place-items-center size-7 rounded-md text-text hover:bg-surface-3 disabled:opacity-50 cursor-pointer">
          <Pause className="size-4" />
        </button>
      </div>
      {e.promptedAt && (
        <div className="px-2.5 pb-2 pt-0.5 text-[12.5px]" role="alert">
          <p className="text-warning font-medium">Still working on this?</p>
          <p className="text-muted text-[11.5px] mb-1.5">The timer stops on its own in 10 minutes if nobody answers.</p>
          <div className="flex gap-1.5">
            <Button size="sm" className="h-7 flex-1" loading={checkin.isPending} onClick={() => checkin.mutate()}>Yes</Button>
            <Button size="sm" variant="secondary" className="h-7 flex-1" onClick={() => pause.mutate()}>Stop</Button>
          </div>
        </div>
      )}
      {error && <p className="px-2.5 pb-2 text-[11.5px] text-danger">{error}</p>}
    </div>
  );
}

/** Play / pause for one of my assignments. Starting here ends whatever else was running. */
export function TimerButton({ slug, assignmentId, size = 'md', label }: { slug: string; assignmentId: string; size?: 'sm' | 'md'; label?: boolean }) {
  const { state, start, pause } = useTimer(slug);
  const running = state?.entry?.assignmentId === assignmentId;
  const busy = start.isPending || pause.isPending;
  const toggle = (ev: React.MouseEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (running) pause.mutate(); else start.mutate(assignmentId);
  };
  if (label) {
    return (
      <Button size="sm" variant={running ? 'secondary' : 'primary'} loading={busy} onClick={toggle}>
        {!busy && (running ? <Pause className="size-4" /> : <Play className="size-4" />)}
        {running ? 'Pause timer' : 'Start timer'}
      </Button>
    );
  }
  return (
    <button onClick={toggle} disabled={busy} aria-label={running ? 'Pause timer' : 'Start timer'} aria-pressed={running}
      className={cx('grid place-items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 shrink-0',
        size === 'sm' ? 'size-7' : 'size-8',
        running ? 'bg-accent text-white border-accent' : 'border-border-strong text-muted hover:text-text hover:border-accent/50')}>
      {running ? <Pause className="size-3.5" /> : <Play className="size-3.5 translate-x-px" />}
    </button>
  );
}
