import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { AuthLayout } from '../../components/brand';
import { Button, Field, Notice } from '../../components/ui';
import { api, errorMessage, fieldErrors, setAccessToken, unwrap } from '../../lib/api';
import { sessionQuery } from '../../lib/queries';
import { PasswordInput } from './shared';

export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = fieldErrors(error);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unwrap(api.auth['reset-password'].$post({ json: { token, password } }));
      setAccessToken(null); // every session was signed out
      qc.setQueryData(sessionQuery.queryKey, null);
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Choose a new password" subtitle="For your security, every device will be signed out.">
      {done ? (
        <div className="space-y-4">
          <Notice tone="success">Your password was changed. Sign in with the new one.</Notice>
          <Link to="/login" className="block"><Button size="lg" className="w-full">Go to sign in</Button></Link>
        </div>
      ) : !token ? (
        <Notice tone="danger">This reset link is incomplete. <Link className="underline" to="/forgot-password">Request a new one</Link>.</Notice>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error && !Object.keys(fields).length ? (
            <Notice tone="danger">{errorMessage(error)} <Link className="underline" to="/forgot-password">Request a new link</Link>.</Notice>
          ) : null}
          <Field label="New password" htmlFor="password" error={fields.password} hint="At least 8 characters.">
            <PasswordInput id="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} invalid={!!fields.password} />
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={busy}>Save new password</Button>
        </form>
      )}
    </AuthLayout>
  );
}
