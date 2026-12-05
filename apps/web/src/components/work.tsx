import { ArrowDown, ArrowUp, ChevronsUp, Minus } from 'lucide-react';
import { PRIORITY_LABEL, type Priority } from '@muster/shared/client';
import { Avatar, cx } from './ui';

export const taskKey = (projectKey: string, n: number) => `${projectKey}-${n}`;

const PRIORITY_STYLE: Record<Priority, { cls: string; Icon: typeof ArrowUp }> = {
  urgent: { cls: 'text-danger bg-danger-soft border-danger/30', Icon: ChevronsUp },
  high: { cls: 'text-warning bg-warning-soft border-warning/30', Icon: ArrowUp },
  medium: { cls: 'text-muted bg-surface-3 border-border-strong', Icon: Minus },
  low: { cls: 'text-faint bg-surface-2 border-border', Icon: ArrowDown },
};

/** Priority is shown with an icon and text, never colour alone (UI rules). */
export function PriorityBadge({ p, compact }: { p: Priority; compact?: boolean }) {
  const { cls, Icon } = PRIORITY_STYLE[p];
  return (
    <span title={`${PRIORITY_LABEL[p]} priority`} className={cx('inline-flex items-center gap-1 h-5.5 rounded-md border text-[11.5px] font-medium', compact ? 'px-1' : 'px-1.5', cls)}>
      <Icon className="size-3" aria-hidden />{!compact && PRIORITY_LABEL[p]}
      {compact && <span className="sr-only">{PRIORITY_LABEL[p]}</span>}
    </span>
  );
}

export function StageChip({ name, color }: { name: string; color: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5 h-5.5 px-2 rounded-md bg-surface-3 border border-border-strong text-[11.5px] font-medium whitespace-nowrap">
      <span className="size-2 rounded-full" style={{ background: color ?? 'var(--color-accent)' }} aria-hidden />{name}
    </span>
  );
}

export function AvatarStack({ names, max = 3, size = 22 }: { names: string[]; max?: number; size?: number }) {
  if (!names.length) return <span className="text-faint text-[12px]">—</span>;
  return (
    <span className="inline-flex items-center -space-x-1.5" title={names.join(', ')}>
      {names.slice(0, max).map((n, i) => <span key={i} className="rounded-full ring-2 ring-surface-1"><Avatar name={n} size={size} /></span>)}
      {names.length > max && <span className="rounded-full ring-2 ring-surface-1 bg-surface-3 grid place-items-center text-[10px] text-muted" style={{ width: size, height: size }}>+{names.length - max}</span>}
    </span>
  );
}

const dueFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
/** "12 Dec", red when overdue. */
export function DueDate({ at, done }: { at: string | null; done?: boolean }) {
  if (!at) return <span className="text-faint">—</span>;
  const d = new Date(at);
  const overdue = !done && d.getTime() < Date.now();
  return <span className={cx('whitespace-nowrap', overdue ? 'text-danger font-medium' : 'text-muted')} title={d.toLocaleString()}>{overdue && 'Overdue · '}{dueFmt.format(d)}</span>;
}
