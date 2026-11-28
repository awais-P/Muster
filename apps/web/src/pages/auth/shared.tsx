import { useState, type InputHTMLAttributes } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Mail } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Input } from '../../components/ui';
import { api, setAccessToken, unwrap } from '../../lib/api';
import { sessionQuery } from '../../lib/queries';
import { safeNext } from '../../router';

/** After login/sign-up: keep the token in memory, load the session, go where the user was heading. */
export function useCompleteAuth() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  return async (accessToken: string, fallback = '/') => {
    setAccessToken(accessToken);
    const me = await unwrap(api.me.$get());
    qc.setQueryData(sessionQuery.queryKey, me);
    navigate(safeNext(params.get('next')) ?? fallback, { replace: true });
  };
}

export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input {...props} type={show ? 'text' : 'password'} className="pr-10" />
      <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-faint hover:text-text cursor-pointer">
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

/** Development helper: emails are not really sent yet, so link to the in-app mailbox. */
export function DevMailboxHint() {
  if (!import.meta.env.DEV) return null;
  return (
    <Link to="/dev/mailbox" target="_blank" className="inline-flex items-center gap-1.5 text-[12.5px] text-accent-text hover:underline">
      <Mail className="size-3.5" /> Open dev mailbox
    </Link>
  );
}

export const withNext = (path: string, next: string | null) => (next ? `${path}?next=${encodeURIComponent(next)}` : path);
