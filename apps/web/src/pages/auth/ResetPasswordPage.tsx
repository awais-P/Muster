import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { AuthButton, AuthError, AuthField, AuthLayout, AuthSuccess } from '../../components/AuthLayout';
import { api, errorMessage, fieldErrors, setAccessToken, unwrap } from '../../lib/api';
import { sessionQuery } from '../../lib/queries';
import { PasswordInput } from './shared';

export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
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
    <AuthLayout title="New password" subtitle="For your security, every device will be signed out.">
      {done ? (
        <div className="space-y-4">
          <AuthSuccess>Your password was changed. Log in with the new one.</AuthSuccess>
          <AuthButton onClick={() => navigate('/login')}>Go to log in</AuthButton>
        </div>
      ) : !token ? (
        <AuthError>This reset link is incomplete. <Link className="underline" to="/forgot-password">Request a new one</Link>.</AuthError>
      ) : (
        <form onSubmit={submit} className="space-y-5" noValidate>
          {error && !Object.keys(fields).length ? (
            <AuthError>{errorMessage(error)} <Link className="underline" to="/forgot-password">Request a new link</Link>.</AuthError>
          ) : null}
          <AuthField label="New password" htmlFor="password" error={fields.password} hint="At least 8 characters.">
            <PasswordInput id="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Create a new password" invalid={!!fields.password} />
          </AuthField>
          <AuthButton type="submit" loading={busy}>Save new password</AuthButton>
        </form>
      )}
    </AuthLayout>
  );
}
