import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AuthLayout } from '../../components/brand';
import { Button, Field, Input, Notice } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { PasswordInput, useCompleteAuth, withNext } from './shared';

export default function SignupPage() {
  const [params] = useSearchParams();
  const next = params.get('next');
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
    <AuthLayout title="Create your account" subtitle="Set up Muster for your team in a few minutes."
      footer={<>Already have an account? <Link className="text-accent-text hover:underline" to={withNext('/login', next)}>Sign in</Link></>}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && !Object.keys(fields).length ? <Notice tone="danger">{errorMessage(error)}</Notice> : null}
        <Field label="Full name" htmlFor="fullName" error={fields.fullName}>
          <Input id="fullName" autoComplete="name" autoFocus value={form.fullName} onChange={set('fullName')} invalid={!!fields.fullName} placeholder="Ayesha Khan" />
        </Field>
        <Field label="Work email" htmlFor="email" error={fields.email}>
          <Input id="email" type="email" autoComplete="email" value={form.email} onChange={set('email')} invalid={!!fields.email} placeholder="you@company.com" />
        </Field>
        <Field label="Password" htmlFor="password" error={fields.password} hint="At least 8 characters. A short sentence works well.">
          <PasswordInput id="password" autoComplete="new-password" value={form.password} onChange={set('password')} invalid={!!fields.password} />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>Create account</Button>
      </form>
    </AuthLayout>
  );
}
