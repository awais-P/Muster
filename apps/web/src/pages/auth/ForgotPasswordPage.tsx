import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AuthButton, AuthError, AuthField, AuthLayout, AuthSuccess, authInputProps } from '../../components/AuthLayout';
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
    <AuthLayout title="Reset" subtitle="We will email you a link to choose a new password."
      footer={<Link className="hover:text-[var(--mk-lilac)]" to="/login">Back to log in</Link>}>
      {sent ? (
        <div className="space-y-4">
          <AuthSuccess>If an account exists for <b>{email}</b>, a reset link is on its way. It works for 30 minutes.</AuthSuccess>
          <DevMailboxHint />
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5" noValidate>
          {error && !Object.keys(fields).length ? <AuthError>{errorMessage(error)}</AuthError> : null}
          <AuthField label="Email" htmlFor="email" error={fields.email}>
            <input id="email" type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Enter your email address" {...authInputProps(!!fields.email)} />
          </AuthField>
          <AuthButton type="submit" loading={busy}>Send reset link</AuthButton>
        </form>
      )}
    </AuthLayout>
  );
}
