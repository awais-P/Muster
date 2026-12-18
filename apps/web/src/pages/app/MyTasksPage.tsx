import { useQuery } from '@tanstack/react-query';
import { ListChecks } from 'lucide-react';
import { Link } from 'react-router';
import { Card, EmptyState, Notice, Spinner } from '../../components/ui';
import { BugCount } from '../../components/bugs';
import { hm, TimerButton } from '../../components/timer';
import { DueDate, PriorityBadge, StageChip, taskKey } from '../../components/work';
import { errorMessage } from '../../lib/api';
import { myTasksQuery } from '../../lib/queries';
import { useShell } from './AppShell';

/** FR-3.6 — what is waiting on me right now, most urgent first. Members' home for daily work. */
export default function MyTasksPage() {
  const { org } = useShell();
  const q = useQuery(myTasksQuery(org.slug));
  return (
    <div className="max-w-4xl mx-auto px-5 md:px-8 py-8 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">My tasks</h1>
        <p className="text-[13px] text-muted mt-1">Tasks waiting on you in their current stage, most urgent first. Press play when you start working; starting another task pauses the current one.</p>
      </header>
      {q.isPending ? <div className="py-16 grid place-items-center"><Spinner /></div>
        : q.isError ? <Notice tone="danger">{errorMessage(q.error)}</Notice>
        : q.data.tasks.length === 0 ? (
          <Card><EmptyState icon={<ListChecks className="size-5" />} title="Nothing waiting on you">When a supervisor assigns you to a task’s current stage, it shows up here.</EmptyState></Card>
        ) : (
          <Card>
            <ul className="divide-y divide-border">
              {q.data.tasks.map((t) => (
                <li key={t.id} className="flex items-center gap-3 pl-4 hover:bg-surface-2 transition-colors">
                  <TimerButton slug={org.slug} assignmentId={t.assignmentId} />
                  <Link to={`/o/${org.slug}/p/${t.projectKey}?task=${t.id}`} className="flex flex-1 min-w-0 items-center gap-3 pr-5 py-3.5">
                    <PriorityBadge p={t.priority} compact />
                    <span className="font-mono text-[12px] text-muted w-16 shrink-0">{taskKey(t.projectKey, t.number)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium flex items-center gap-2"><span className="truncate">{t.title}</span><BugCount n={t.openBugs} /></p>
                      <p className="text-[12.5px] text-muted truncate">{t.projectName}{t.externalRef ? ` · CRF ${t.externalRef}` : ''}</p>
                    </div>
                    <span className="hidden sm:inline"><StageChip name={t.stageName} color={t.stageColor} /></span>
                    <span className="hidden sm:inline text-[12px] text-muted tabular-nums w-14 text-right" title="Your time on this stage">{hm(t.myTrackedSeconds)}</span>
                    <span className="text-[12.5px] w-24 text-right"><DueDate at={t.dueAt as unknown as string | null} /></span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
    </div>
  );
}
