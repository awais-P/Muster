import { useState, type InputHTMLAttributes } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Mail } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, setAccessToken, unwrap } from '../../lib/api';
import { sessionQuery } from '../../lib/queries';
import { safeNext } from '../../router';

/** After login/sign-up: keep the token in memory, load the session, go where the user was heading. */
export function useCompleteAuth() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  return async (accessToken: string, fallback = '/app') => {
    setAccessToken(accessToken);
    const me = await unwrap(api.me.$get());
    qc.setQueryData(sessionQuery.queryKey, me);
    navigate(safeNext(params.get('next')) ?? fallback, { replace: true });
  };
}

export function PasswordInput({ invalid, ...props }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input {...props} type={show ? 'text' : 'password'} className="mk-input pr-12" aria-invalid={invalid || undefined} />
      <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-[#8d88a3] hover:text-white cursor-pointer">
        {show ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
      </button>
    </div>
  );
}

/** Development helper: emails are not really sent yet, so link to the in-app mailbox. */
export function DevMailboxHint() {
  if (!import.meta.env.DEV) return null;
  return (
    <Link to="/dev/mailbox" target="_blank" className="inline-flex items-center gap-1.5 text-[13px] text-[var(--mk-lilac)] hover:underline">
      <Mail className="size-3.5" /> Open dev mailbox
    </Link>
  );
}

export const withNext = (path: string, next: string | null) => (next ? `${path}?next=${encodeURIComponent(next)}` : path);
