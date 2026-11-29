import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AuthButton, AuthError, AuthField, AuthLayout, authInputProps } from '../../components/AuthLayout';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { PasswordInput, useCompleteAuth, withNext } from './shared';

export default function LoginPage() {
  const [params] = useSearchParams();
  const next = params.get('next');
  const navigate = useNavigate();
  const complete = useCompleteAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = fieldErrors(error);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await unwrap(api.auth.login.$post({ json: { email, password, remember } }));
      await complete(r.accessToken);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Log in">
      <form onSubmit={submit} className="space-y-5" noValidate>
        {error && !Object.keys(fields).length ? <AuthError>{errorMessage(error)}</AuthError> : null}
        <AuthField label="Email" htmlFor="email" error={fields.email}>
          <input id="email" type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)}
            placeholder="Enter your email address" {...authInputProps(!!fields.email)} />
        </AuthField>
        <AuthField label="Password" htmlFor="password" error={fields.password}>
          <PasswordInput id="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter your password" invalid={!!fields.password} />
        </AuthField>
        <div className="flex items-center justify-between text-[14px]">
          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="size-4 accent-[var(--mk-lilac)]" />
            Keep me signed in
          </label>
          <Link to="/forgot-password" className="hover:text-[var(--mk-lilac)]">Forgot password</Link>
        </div>
        <div className="space-y-2.5 pt-2">
          <AuthButton type="submit" loading={busy}>Log in</AuthButton>
          <AuthButton type="button" variant="outline" onClick={() => navigate(withNext('/signup', next))}>Sign up</AuthButton>
        </div>
      </form>
    </AuthLayout>
  );
}
