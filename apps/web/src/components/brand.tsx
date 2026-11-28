import type { ReactNode } from 'react';
import { Link } from 'react-router';

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <linearGradient id="mg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a78bfa" />
          <stop offset="1" stopColor="#7c3aed" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="#191427" />
      <rect x="0.5" y="0.5" width="63" height="63" rx="14.5" fill="none" stroke="#3b2f5c" />
      <path d="M16 46V18h6l10 14 10-14h6v28h-7V30l-9 12-9-12v16z" fill="url(#mg)" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark />
      <span className="text-[17px] font-semibold tracking-tight">Muster</span>
    </span>
  );
}

/** Centered card on the violet glow, used by every signed-out screen. */
export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="min-h-full bg-glow flex flex-col items-center justify-center px-4 py-10">
      <Link to="/" className="mb-8" aria-label="Muster home"><Logo /></Link>
      <div className="w-full max-w-[400px] rounded-2xl bg-surface-1/90 border border-border p-7 shadow-2xl shadow-black/50 backdrop-blur">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="text-[13.5px] text-muted mt-1.5">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </div>
      {footer && <div className="mt-5 text-[13px] text-muted text-center">{footer}</div>}
      <p className="mt-10 text-[12px] text-faint">Your team, accounted for.</p>
    </main>
  );
}
