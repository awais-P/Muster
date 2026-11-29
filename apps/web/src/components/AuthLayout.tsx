import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ArrowLeft, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router';
import '../styles/marketing.css';
import { DitherCanvas, Roll } from '../pages/landing/effects';

/** Split screen used by every signed-out screen: animated art on the left, the form on the right. */
export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="mk min-h-full lg:grid lg:grid-cols-[40%_60%]">
      <aside className="hidden lg:block sticky top-0 h-svh overflow-hidden bg-[radial-gradient(110%_80%_at_20%_110%,#5b2bd6_0%,#2a1463_40%,#0b0a10_100%)]">
        <DitherCanvas fg="#d9c7ff" cell={7} seed={7} intensity={0.8} />
        <div className="absolute inset-0 opacity-[0.06] bg-[repeating-linear-gradient(0deg,#fff_0_1px,transparent_1px_3px)]" aria-hidden />
        {/* Keep the logo and tagline readable over the art */}
        <div className="absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-[#0b0a10]/80 to-transparent" aria-hidden />
        <div className="absolute inset-x-0 bottom-0 h-[45%] bg-gradient-to-t from-[#0b0a10] via-[#0b0a10]/75 to-transparent" aria-hidden />
        <Link to="/" className="roll-host absolute left-[30px] top-5 px-4 py-1.5 rounded-[50%] shadow-[inset_0_0_0_1.4px_var(--mk-lilac)] f-ui font-semibold text-[17px] tracking-tight bg-black/30">
          <Roll>MUSTER</Roll>
        </Link>
        <div className="absolute left-[30px] right-[30px] bottom-8">
          <p className="f-display text-[34px] leading-[1.1] max-w-[14ch]">Your team, accounted for.</p>
          <p className="f-mono text-[12px] text-white/60 mt-4">who_is_here · what_they_are_on · how_long</p>
        </div>
      </aside>

      <main className="min-h-svh flex flex-col px-5 lg:px-[30px]">
        <div className="h-16 flex items-center justify-between">
          <Link to="/" className="lg:hidden roll-host px-4 py-1.5 rounded-[50%] shadow-[inset_0_0_0_1.4px_var(--mk-lilac)] f-ui font-semibold text-[16px] tracking-tight">
            <Roll>MUSTER</Roll>
          </Link>
          <Link to="/" className="ml-auto roll-host nav-link text-[15px] inline-flex items-center gap-1.5">
            <ArrowLeft className="size-4" /><Roll>HOME</Roll>
          </Link>
        </div>
        <div className="flex-1 flex items-center justify-center py-10">
          <div className="w-full max-w-[400px]">
            <h1 className="f-ui font-bold text-[clamp(44px,6vw,68px)] leading-none tracking-[-0.04em] text-center">{title}</h1>
            {subtitle && <p className="text-[15px] text-[var(--mk-dim)] text-center mt-4 leading-relaxed">{subtitle}</p>}
            <div className="mt-10">{children}</div>
            {footer && <div className="mt-8 text-[14px] text-[var(--mk-dim)] text-center">{footer}</div>}
          </div>
        </div>
      </main>
    </div>
  );
}

export function AuthField({ label, htmlFor, error, hint, action, children }: { label: string; htmlFor: string; error?: string; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label htmlFor={htmlFor} className="text-[14px] font-semibold">{label}</label>
        {action}
      </div>
      {children}
      {error ? <p className="text-[13px] text-[#f87171] mt-1.5">{error}</p> : hint ? <p className="text-[13px] text-[var(--mk-dim)] mt-1.5">{hint}</p> : null}
    </div>
  );
}

/** Solid (primary) or outline (secondary) full-width square button. */
export function AuthButton({ variant = 'solid', loading, disabled, children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'solid' | 'outline'; loading?: boolean }) {
  const look = variant === 'solid'
    ? 'bg-[var(--mk-ink)] text-[#0b0a10] hover:bg-[var(--mk-lime)]'
    : 'bg-transparent text-[var(--mk-ink)] shadow-[inset_0_0_0_1px_rgb(241_238_248/0.25)] hover:shadow-[inset_0_0_0_1px_var(--mk-lilac)]';
  return (
    <button {...rest} disabled={disabled || loading}
      className={`w-full h-14 inline-flex items-center justify-center gap-2 text-[17px] font-semibold tracking-[-0.01em] transition-[background-color,box-shadow,color] duration-300 cursor-pointer disabled:opacity-60 disabled:pointer-events-none ${look} ${className}`}>
      {loading && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export const authInputProps = (invalid?: boolean) => ({ className: 'mk-input', 'aria-invalid': invalid || undefined });

export function AuthError({ children }: { children: ReactNode }) {
  return <div role="alert" className="border border-[#f87171]/40 bg-[#f87171]/10 text-[#fecaca] text-[14px] px-4 py-3">{children}</div>;
}
export function AuthSuccess({ children }: { children: ReactNode }) {
  return <div role="status" className="border border-[var(--mk-lime)]/40 bg-[var(--mk-lime)]/10 text-[14px] px-4 py-3">{children}</div>;
}
