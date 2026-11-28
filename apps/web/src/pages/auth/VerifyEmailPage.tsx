import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { AuthLayout } from '../../components/brand';
import { Button, Notice, Spinner } from '../../components/ui';
import { api, errorMessage, unwrap } from '../../lib/api';
import { sessionQuery } from '../../lib/queries';

export default function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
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
    <AuthLayout title="Email verification">
      {state === 'working' ? (
        <div className="flex items-center gap-3 text-muted"><Spinner /> Verifying your email…</div>
      ) : state === 'done' ? (
        <div className="space-y-4">
          <Notice tone="success">Your email is verified. Thanks!</Notice>
          <Link to="/" className="block"><Button size="lg" className="w-full">Continue to Muster</Button></Link>
        </div>
      ) : (
        <div className="space-y-4">
          <Notice tone="danger">{state.error}</Notice>
          <p className="text-[13px] text-muted">Sign in and use “Resend email” on the banner to get a new link.</p>
          <Link to="/" className="block"><Button variant="secondary" size="lg" className="w-full">Go to Muster</Button></Link>
        </div>
      )}
    </AuthLayout>
  );
}
