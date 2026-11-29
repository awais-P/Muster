import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { AuthButton, AuthError, AuthField, AuthLayout, authInputProps } from '../../components/AuthLayout';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { PasswordInput, useCompleteAuth, withNext } from './shared';

export default function SignupPage() {
  const [params] = useSearchParams();
  const next = params.get('next');
  const navigate = useNavigate();
  const complete = useCompleteAuth();
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = fieldErrors(error);
  const set = (k: keyof typeof form) => (e: ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await unwrap(api.auth.signup.$post({ json: form }));
      await complete(r.accessToken, '/onboarding');
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Sign up" subtitle="Set up Muster for your team in a few minutes.">
      <form onSubmit={submit} className="space-y-5" noValidate>
        {error && !Object.keys(fields).length ? <AuthError>{errorMessage(error)}</AuthError> : null}
        <AuthField label="Full name" htmlFor="fullName" error={fields.fullName}>
          <input id="fullName" autoComplete="name" autoFocus value={form.fullName} onChange={set('fullName')} placeholder="Enter your full name" {...authInputProps(!!fields.fullName)} />
        </AuthField>
        <AuthField label="Work email" htmlFor="email" error={fields.email}>
          <input id="email" type="email" autoComplete="email" value={form.email} onChange={set('email')} placeholder="Enter your email address" {...authInputProps(!!fields.email)} />
        </AuthField>
        <AuthField label="Password" htmlFor="password" error={fields.password} hint="At least 8 characters. A short sentence works well.">
          <PasswordInput id="password" autoComplete="new-password" value={form.password} onChange={set('password')} placeholder="Create a password" invalid={!!fields.password} />
        </AuthField>
        <div className="space-y-2.5 pt-2">
          <AuthButton type="submit" loading={busy}>Create account</AuthButton>
          <AuthButton type="button" variant="outline" onClick={() => navigate(withNext('/login', next))}>I already have an account</AuthButton>
        </div>
      </form>
    </AuthLayout>
  );
}
