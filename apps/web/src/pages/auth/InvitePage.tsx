import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { useNavigate, useParams } from 'react-router';
import { ROLE_LABEL } from '@muster/shared/client';
import { AuthButton, AuthError, AuthLayout } from '../../components/AuthLayout';
import { api, errorMessage, unwrap } from '../../lib/api';
import { rememberOrg, sessionQuery, useSession } from '../../lib/queries';

export default function InvitePage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const session = useSession();
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: () => unwrap(api.invitations[':token'].$get({ param: { token } })),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (preview.isPending || session.isPending) {
    return <div className="mk min-h-full grid place-items-center"><LoaderCircle className="size-6 animate-spin text-[var(--mk-lilac)]" /></div>;
  }
  if (preview.isError) {
    return (
      <AuthLayout title="Invite" subtitle="Ask the person who invited you to send a new invitation.">
        <AuthError>{errorMessage(preview.error)}</AuthError>
      </AuthLayout>
    );
  }
  const inv = preview.data.invitation;
  const here = encodeURIComponent(`/invite/${token}`);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const r = await unwrap(api.invitations[':token'].accept.$post({ param: { token } }));
      await qc.invalidateQueries({ queryKey: sessionQuery.queryKey });
      rememberOrg(r.organization.slug);
      navigate(`/o/${r.organization.slug}`, { replace: true });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Join" subtitle={<><b className="text-white">{inv.invitedByName}</b> invited you to work together on Muster.</>}>
      <div className="border border-[var(--mk-line)] bg-[#13111b] p-5 mb-6">
        <p className="f-mono text-[12px] text-[var(--mk-dim)]">organization</p>
        <p className="f-display text-[30px] leading-tight mt-1">{inv.orgName}</p>
        <div className="flex items-center justify-between mt-4 text-[14px]">
          <span className="text-[var(--mk-dim)]">{inv.email ? `For ${inv.email}` : 'Invite link'}</span>
          <span className="f-ui font-bold px-2 bg-[var(--mk-lilac)] text-black">{ROLE_LABEL[inv.role].toUpperCase()}</span>
        </div>
      </div>
      {error && <div className="mb-4"><AuthError>{error}</AuthError></div>}
      {session.data ? (
        <div className="space-y-3">
          <AuthButton loading={busy} onClick={accept}>Accept and join</AuthButton>
          <p className="text-[13px] text-[var(--mk-dim)] text-center">Signed in as {session.data.user.email}</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          <AuthButton onClick={() => navigate(`/signup?next=${here}`)}>Create an account to join</AuthButton>
          <AuthButton variant="outline" onClick={() => navigate(`/login?next=${here}`)}>I already have an account</AuthButton>
        </div>
      )}
    </AuthLayout>
  );
}
