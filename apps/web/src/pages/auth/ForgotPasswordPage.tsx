import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AuthLayout } from '../../components/brand';
import { Button, Field, Input, Notice } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { DevMailboxHint } from './shared';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = fieldErrors(error);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unwrap(api.auth['forgot-password'].$post({ json: { email } }));
      setSent(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Reset your password" subtitle="We will email you a link to choose a new one."
      footer={<Link className="text-accent-text hover:underline" to="/login">Back to sign in</Link>}>
      {sent ? (
        <div className="space-y-4">
          <Notice tone="success">If an account exists for <b>{email}</b>, a reset link is on its way. It works for 30 minutes.</Notice>
          <DevMailboxHint />
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error && !Object.keys(fields).length ? <Notice tone="danger">{errorMessage(error)}</Notice> : null}
          <Field label="Email" htmlFor="email" error={fields.email}>
            <Input id="email" type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!fields.email} placeholder="you@company.com" />
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={busy}>Send reset link</Button>
        </form>
      )}
    </AuthLayout>
  );
}
