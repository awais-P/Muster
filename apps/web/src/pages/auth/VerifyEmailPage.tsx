import { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { AuthButton, AuthError, AuthLayout, AuthSuccess } from '../../components/AuthLayout';
import { api, errorMessage, unwrap } from '../../lib/api';
import { sessionQuery } from '../../lib/queries';

export default function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [state, setState] = useState<'working' | 'done' | { error: string }>('working');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice; the token is single-use
    started.current = true;
    unwrap(api.auth['verify-email'].$post({ json: { token } }))
      .then(() => { setState('done'); void qc.invalidateQueries({ queryKey: sessionQuery.queryKey }); })
      .catch((e: unknown) => setState({ error: errorMessage(e) }));
  }, [token, qc]);

  return (
    <AuthLayout title="Verify">
      {state === 'working' ? (
        <p className="flex items-center justify-center gap-3 text-[var(--mk-dim)]"><LoaderCircle className="size-5 animate-spin" /> Verifying your email…</p>
      ) : state === 'done' ? (
        <div className="space-y-4">
          <AuthSuccess>Your email is verified. Thanks!</AuthSuccess>
          <AuthButton onClick={() => navigate('/app')}>Continue to Muster</AuthButton>
        </div>
      ) : (
        <div className="space-y-4">
          <AuthError>{state.error}</AuthError>
          <p className="text-[14px] text-[var(--mk-dim)]">Log in and use “Resend email” on the banner to get a new link.</p>
          <AuthButton variant="outline" onClick={() => navigate('/app')}>Go to Muster</AuthButton>
        </div>
      )}
    </AuthLayout>
  );
}
