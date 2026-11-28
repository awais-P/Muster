import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut, Monitor, Smartphone } from 'lucide-react';
import { Badge, Button, Card, CardHeader, Field, Input, Notice, Spinner } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { describeDevice, relativeTime } from '../../lib/format';
import { sessionQuery, sessionsQuery } from '../../lib/queries';
import { useShell } from './AppShell';

export default function AccountPage() {
  const { session } = useShell();
  const qc = useQueryClient();
  const [fullName, setFullName] = useState(session.user.fullName);
  const save = useMutation({
    mutationFn: () => unwrap(api.me.$patch({ json: { fullName } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: sessionQuery.queryKey }),
  });
  const sessions = useQuery(sessionsQuery);
  const revoke = useMutation({
    mutationFn: (id: string) => unwrap(api.me.sessions[':id'].$delete({ param: { id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: sessionsQuery.queryKey }),
  });
  const revokeOthers = useMutation({
    mutationFn: () => unwrap(api.me.sessions['revoke-others'].$post()),
    onSuccess: () => qc.invalidateQueries({ queryKey: sessionsQuery.queryKey }),
  });
  const fields = fieldErrors(save.error);
  const others = sessions.data?.sessions.filter((s) => !s.current).length ?? 0;

  function submit(e: FormEvent) { e.preventDefault(); save.mutate(); }

  return (
    <div className="max-w-3xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Account and devices</h1>

      <Card>
        <CardHeader title="Profile" />
        <form onSubmit={submit} className="px-5 pb-5 space-y-4" noValidate>
          <Field label="Full name" htmlFor="fullName" error={fields.fullName}>
            <Input id="fullName" value={fullName} onChange={(e) => setFullName(e.target.value)} invalid={!!fields.fullName} />
          </Field>
          <Field label="Email" htmlFor="email">
            <div className="flex items-center gap-2">
              <Input id="email" value={session.user.email} disabled />
              {session.user.emailVerified ? <Badge tone="success">Verified</Badge> : <Badge tone="warning">Not verified</Badge>}
            </div>
          </Field>
          {save.isError && !Object.keys(fields).length && <Notice tone="danger">{errorMessage(save.error)}</Notice>}
          <div className="flex items-center gap-3">
            <Button type="submit" loading={save.isPending} disabled={fullName.trim() === session.user.fullName}>Save</Button>
            {save.isSuccess && <span className="text-[13px] text-success">Saved</span>}
          </div>
        </form>
      </Card>

      <Card>
        <CardHeader title="Signed-in devices" description="Sign out of any device you do not recognise."
          action={others > 0 && (
            <Button variant="secondary" size="sm" loading={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
              <LogOut className="size-4" />Sign out of other devices
            </Button>
          )} />
        {sessions.isPending ? <div className="py-10 grid place-items-center"><Spinner /></div>
          : sessions.isError ? <div className="p-5"><Notice tone="danger">{errorMessage(sessions.error)}</Notice></div>
          : (
            <ul className="divide-y divide-border border-t border-border">
              {sessions.data.sessions.map((s) => {
                const device = describeDevice(s.userAgent);
                const mobile = /Android|iOS/.test(device);
                return (
                  <li key={s.id} className="flex items-center gap-3.5 px-5 py-3">
                    <span className="size-9 rounded-lg bg-surface-3 border border-border-strong grid place-items-center text-muted shrink-0">
                      {mobile ? <Smartphone className="size-4" /> : <Monitor className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate">{device}</p>
                      <p className="text-[12.5px] text-muted truncate">{!s.ip ? 'Unknown IP' : /^(::1|127\.|::ffff:127\.)/.test(s.ip) ? 'Local' : s.ip} · active {relativeTime(s.lastUsedAt)}</p>
                    </div>
                    {s.current ? <Badge tone="accent">This device</Badge> : (
                      <Button variant="ghost" size="sm" loading={revoke.isPending && revoke.variables === s.id} onClick={() => revoke.mutate(s.id)}>Sign out</Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
      </Card>
    </div>
  );
}
