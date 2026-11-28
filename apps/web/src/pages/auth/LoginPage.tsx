import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AuthLayout } from '../../components/brand';
import { Button, Field, Input, Notice } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { PasswordInput, useCompleteAuth, withNext } from './shared';

export default function LoginPage() {
  const [params] = useSearchParams();
  const next = params.get('next');
  const complete = useCompleteAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = fieldErrors(error);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await unwrap(api.auth.login.$post({ json: { email, password } }));
      await complete(r.accessToken);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Welcome back" subtitle="Sign in to your Muster workspace."
      footer={<>New to Muster? <Link className="text-accent-text hover:underline" to={withNext('/signup', next)}>Create an account</Link></>}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && !Object.keys(fields).length ? <Notice tone="danger">{errorMessage(error)}</Notice> : null}
        <Field label="Email" htmlFor="email" error={fields.email}>
          <Input id="email" type="email" autoComplete="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!fields.email} placeholder="you@company.com" />
        </Field>
        <Field label="Password" htmlFor="password" error={fields.password}
          action={<Link to="/forgot-password" className="text-[12.5px] text-accent-text hover:underline">Forgot password?</Link>}>
          <PasswordInput id="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} invalid={!!fields.password} />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>Sign in</Button>
      </form>
    </AuthLayout>
  );
}
