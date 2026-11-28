import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ShieldCheck } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { ROLE_LABEL } from '@muster/shared/client';
import { AuthLayout } from '../../components/brand';
import { Badge, Button, FullPageSpinner, Notice } from '../../components/ui';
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

  if (preview.isPending || session.isPending) return <FullPageSpinner />;
  if (preview.isError) {
    return (
      <AuthLayout title="Invitation not available">
        <Notice tone="danger">{errorMessage(preview.error)}</Notice>
        <p className="text-[13px] text-muted mt-4">Ask the person who invited you to send a new invitation.</p>
      </AuthLayout>
    );
  }
  const inv = preview.data.invitation;
  const here = `/invite/${token}`;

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
    <AuthLayout title={`Join ${inv.orgName}`} subtitle={<><b className="text-text">{inv.invitedByName}</b> invited you to work together on Muster.</>}>
      <div className="rounded-xl bg-surface-2 border border-border p-4 flex items-center gap-3.5 mb-5">
        <div className="size-10 rounded-lg bg-accent-soft grid place-items-center text-accent-text"><Building2 className="size-5" /></div>
        <div className="min-w-0 flex-1">
          <p className="font-medium truncate">{inv.orgName}</p>
          <p className="text-[12.5px] text-muted truncate">{inv.email ? `For ${inv.email}` : 'Invite link'}</p>
        </div>
        <Badge tone="accent"><ShieldCheck className="size-3" />{ROLE_LABEL[inv.role]}</Badge>
      </div>
      {error && <Notice tone="danger" className="mb-4">{error}</Notice>}
      {session.data ? (
        <div className="space-y-3">
          <Button size="lg" className="w-full" loading={busy} onClick={accept}>Accept and join</Button>
          <p className="text-[12.5px] text-faint text-center">Signed in as {session.data.user.email}</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          <Link to={`/signup?next=${encodeURIComponent(here)}`} className="block"><Button size="lg" className="w-full">Create an account to join</Button></Link>
          <Link to={`/login?next=${encodeURIComponent(here)}`} className="block"><Button variant="secondary" size="lg" className="w-full">I already have an account</Button></Link>
        </div>
      )}
    </AuthLayout>
  );
}
