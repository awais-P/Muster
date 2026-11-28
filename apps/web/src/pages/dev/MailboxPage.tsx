import { useQuery } from '@tanstack/react-query';
import { Inbox } from 'lucide-react';
import { Card, EmptyState, FullPageSpinner } from '../../components/ui';
import { api, unwrap } from '../../lib/api';

/** Open links on the current dev server even if Vite picked a different port than APP_URL. */
const localPath = (link: string) => { try { const u = new URL(link); return u.pathname + u.search; } catch { return link; } };

/** Development only: the emails Muster would have sent. */
export default function MailboxPage() {
  const q = useQuery({ queryKey: ['dev-mailbox'], queryFn: () => unwrap(api.dev.mailbox.$get()), refetchInterval: 3000 });
  if (q.isPending) return <FullPageSpinner />;
  const mails = q.data?.mails ?? [];
  return (
    <main className="max-w-3xl mx-auto p-6 space-y-4">
      <h1 className="text-lg font-semibold">Dev mailbox</h1>
      <p className="text-muted text-[13px]">Emails are not sent in development. They appear here (newest first) and in the API console.</p>
      <Card>
        {mails.length === 0 ? (
          <EmptyState icon={<Inbox className="size-5" />} title="No emails yet" />
        ) : (
          <ul className="divide-y divide-border">
            {mails.map((m, i) => (
              <li key={i} className="p-4 space-y-1">
                <div className="flex justify-between gap-3 text-[12.5px] text-faint"><span>To {m.to}</span><span>{new Date(m.sentAt).toLocaleTimeString()}</span></div>
                <p className="font-medium">{m.subject}</p>
                {m.link && <a className="text-accent-text hover:underline break-all text-[13px]" href={localPath(m.link)}>{m.link}</a>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </main>
  );
}
