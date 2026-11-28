import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { AlertCircle, CheckCircle2, Info, LoaderCircle, TriangleAlert } from 'lucide-react';

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
};

const variants = {
  primary: 'bg-accent text-white hover:bg-accent-hover shadow-[0_0_0_1px_rgb(167_139_250/0.25),0_6px_20px_-8px_rgb(139_92_246/0.6)]',
  secondary: 'bg-surface-3 text-text border border-border-strong hover:bg-[#28243a]',
  ghost: 'text-muted hover:text-text hover:bg-surface-3',
  danger: 'bg-danger-soft text-danger border border-danger/30 hover:bg-danger/20',
};
const sizes = { sm: 'h-8 px-3 text-[13px]', md: 'h-9 px-4 text-sm', lg: 'h-11 px-5 text-[15px]' };

export function Button({ variant = 'primary', size = 'md', loading, disabled, className, children, ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors select-none',
        'disabled:opacity-55 disabled:pointer-events-none cursor-pointer',
        variants[variant], sizes[size], className,
      )}
    >
      {loading && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

const inputBase =
  'w-full h-10 rounded-lg bg-surface-1 border px-3 text-sm text-text placeholder:text-faint outline-none transition-colors ' +
  'focus:border-accent focus:ring-3 focus:ring-accent-soft disabled:opacity-60';

export function Input({ className, invalid, ...rest }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return <input {...rest} aria-invalid={invalid || undefined} className={cx(inputBase, invalid ? 'border-danger/70' : 'border-border-strong', className)} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...rest} className={cx(inputBase, 'border-border-strong pr-8 appearance-none bg-[length:16px] bg-no-repeat bg-[right_10px_center]', className)}
    style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23a19cb4' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }}>
    {children}
  </select>;
}

export function Field({ label, error, hint, htmlFor, children, action }: { label: string; error?: string; hint?: ReactNode; htmlFor: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label htmlFor={htmlFor} className="text-[13px] font-medium text-muted">{label}</label>
        {action}
      </div>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} className="text-[12.5px] text-danger flex items-center gap-1.5"><AlertCircle className="size-3.5 shrink-0" aria-hidden />{error}</p>
      ) : hint ? <p className="text-[12.5px] text-faint">{hint}</p> : null}
    </div>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <section className={cx('rounded-[var(--radius-card)] bg-surface-1 border border-border', className)}>{children}</section>;
}

export function CardHeader({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-3">
      <div>
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {description && <p className="text-[13px] text-muted mt-0.5">{description}</p>}
      </div>
      {action}
    </div>
  );
}

const badgeTones = {
  accent: 'bg-accent-soft text-accent-text border-accent/25',
  neutral: 'bg-surface-3 text-muted border-border-strong',
  success: 'bg-success-soft text-success border-success/25',
  warning: 'bg-warning-soft text-warning border-warning/25',
  danger: 'bg-danger-soft text-danger border-danger/25',
};
export function Badge({ tone = 'neutral', children, className }: { tone?: keyof typeof badgeTones; children: ReactNode; className?: string }) {
  return <span className={cx('inline-flex items-center gap-1 h-5.5 px-2 rounded-md border text-[11.5px] font-medium whitespace-nowrap', badgeTones[tone], className)}>{children}</span>;
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <LoaderCircle className="size-5 animate-spin text-accent" aria-label={label} />;
}

export function FullPageSpinner() {
  return <div className="h-full grid place-items-center"><Spinner /></div>;
}

const noticeTones = {
  info: { cls: 'bg-accent-soft border-accent/25 text-accent-text', Icon: Info },
  success: { cls: 'bg-success-soft border-success/25 text-success', Icon: CheckCircle2 },
  warning: { cls: 'bg-warning-soft border-warning/25 text-warning', Icon: TriangleAlert },
  danger: { cls: 'bg-danger-soft border-danger/25 text-danger', Icon: AlertCircle },
};
export function Notice({ tone = 'info', children, className }: { tone?: keyof typeof noticeTones; children: ReactNode; className?: string }) {
  const { cls, Icon } = noticeTones[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cx('flex gap-2.5 items-start rounded-lg border px-3.5 py-2.5 text-[13px]', cls, className)}>
      <Icon className="size-4 mt-0.5 shrink-0" aria-hidden />
      <div className="text-text/90">{children}</div>
    </div>
  );
}

const avatarHues = [262, 280, 245, 300, 230, 320];
export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
  const hue = avatarHues[[...name].reduce((a, ch) => a + ch.charCodeAt(0), 0) % avatarHues.length];
  return (
    <span aria-hidden className="inline-grid place-items-center rounded-full font-semibold shrink-0 select-none"
      style={{ width: size, height: size, fontSize: size * 0.38, background: `hsl(${hue} 45% 22%)`, color: `hsl(${hue} 90% 82%)`, boxShadow: `inset 0 0 0 1px hsl(${hue} 50% 35%)` }}>
      {initials || '?'}
    </span>
  );
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="text-center py-10 px-6">
      <div className="mx-auto size-11 rounded-xl bg-surface-3 border border-border-strong grid place-items-center text-accent-text mb-3">{icon}</div>
      <p className="font-medium">{title}</p>
      {children && <div className="text-[13px] text-muted mt-1">{children}</div>}
    </div>
  );
}
