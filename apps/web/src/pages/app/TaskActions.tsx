import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, CheckCheck, CircleCheck, CornerUpLeft, FastForward, RotateCcw, SkipForward } from 'lucide-react';
import { Dialog, Menu, MenuItem } from '../../components/overlays';
import { Button, Field, Notice, Select } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import type { TaskDetail } from '../../lib/queries';

type Props = { slug: string; data: TaskDetail; me?: string };
type Kind = 'send-back' | 'skip' | 'cancel' | 'reopen';

/** FR-4.3 … 4.7 — the buttons that move a task through its pipeline. */
export function TaskActions({ slug, data, me }: Props) {
  const { task, stages, assignments, manageable } = data;
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<Kind | null>(null);
  const current = stages.find((s) => s.id === task.currentStageId);
  const active = task.status !== 'done' && task.status !== 'cancelled';
  const round = Math.max(1, ...assignments.filter((a) => a.stageId === task.currentStageId).map((a) => a.round));
  const roundRows = assignments.filter((a) => a.stageId === task.currentStageId && a.round === round);
  const mine = roundRows.find((a) => a.assigneeId === me && (a.status === 'pending' || a.status === 'in_progress'));
  const passed = roundRows.filter((a) => a.status === 'passed').length;
  const done = () => qc.invalidateQueries({ queryKey: ['org', slug] });
  const pass = useMutation({ mutationFn: () => unwrap(api.o[':slug'].tasks[':id'].pass.$post({ param: { slug, id: task.id } })), onSuccess: done });

  if (!current) return null;
  if (!active) {
    return manageable ? (
      <>
        <Button variant="secondary" size="sm" onClick={() => setDialog('reopen')}><RotateCcw className="size-4" />Reopen</Button>
        {dialog && <ReasonDialog kind={dialog} slug={slug} data={data} onClose={() => setDialog(null)} />}
      </>
    ) : null;
  }
  const canPass = !!mine || manageable;
  const canSendBack = current.canSendBack && (!!mine || manageable);
  if (!canPass && !canSendBack) return null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {canPass && current.kind !== 'done' && (
          <Button size="sm" loading={pass.isPending} onClick={() => pass.mutate()}>
            {mine ? <><CircleCheck className="size-4" />Pass {current.name}</> : <><FastForward className="size-4" />Pass stage for the team</>}
          </Button>
        )}
        {canSendBack && <Button variant="secondary" size="sm" onClick={() => setDialog('send-back')}><CornerUpLeft className="size-4" />Send back</Button>}
        {current.requiredPasses > 1 && <span className="text-[12.5px] text-muted">{passed} of {current.requiredPasses} passed</span>}
        {manageable && (
          <Menu align="right" trigger={({ toggle, open, id }) => (
            <Button variant="ghost" size="sm" onClick={toggle} aria-expanded={open} aria-controls={id}>More…</Button>
          )}>
            {(close) => (
              <>
                <MenuItem onSelect={() => { close(); setDialog('skip'); }}><SkipForward className="size-4 text-muted" />Skip this stage…</MenuItem>
                <MenuItem danger onSelect={() => { close(); setDialog('cancel'); }}><Ban className="size-4" />Cancel task…</MenuItem>
              </>
            )}
          </Menu>
        )}
      </div>
      {pass.isError && <Notice tone="danger">{errorMessage(pass.error)}</Notice>}
      {pass.data && !pass.data.advanced && pass.data.passes !== undefined && (
        <Notice tone="success">Passed. Waiting for {pass.data.required! - pass.data.passes} more before the task moves on.</Notice>
      )}
      {dialog && <ReasonDialog kind={dialog} slug={slug} data={data} onClose={() => setDialog(null)} />}
    </div>
  );
}

const COPY: Record<Kind, { title: string; button: string; hint: string }> = {
  'send-back': { title: 'Send back', button: 'Send back', hint: 'Say what needs fixing. The previous people get it back in a new round.' },
  skip: { title: 'Skip this stage', button: 'Skip stage', hint: 'Why is this stage not needed for this task?' },
  cancel: { title: 'Cancel task', button: 'Cancel task', hint: 'It stays in the history and can be reopened.' },
  reopen: { title: 'Reopen task', button: 'Reopen', hint: 'Why is it coming back?' },
};

function ReasonDialog({ kind, slug, data, onClose }: { kind: Kind; slug: string; data: TaskDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const { task, stages } = data;
  const current = stages.find((s) => s.id === task.currentStageId);
  const targets = kind === 'send-back' ? stages.filter((s) => current && s.position < current.position)
    : kind === 'reopen' ? stages.filter((s) => s.kind !== 'done') : [];
  const [reason, setReason] = useState('');
  const [to, setTo] = useState(kind === 'send-back' ? current?.sendBackToId ?? targets[0]?.id ?? '' : '');
  const run = useMutation({
    mutationFn: () => {
      const param = { slug, id: task.id };
      if (kind === 'send-back') return unwrap(api.o[':slug'].tasks[':id']['send-back'].$post({ param, json: { reason, ...(to ? { toStageId: to } : {}) } }));
      if (kind === 'reopen') return unwrap(api.o[':slug'].tasks[':id'].reopen.$post({ param, json: { reason, ...(to ? { toStageId: to } : {}) } }));
      if (kind === 'skip') return unwrap(api.o[':slug'].tasks[':id'].skip.$post({ param, json: { reason } }));
      return unwrap(api.o[':slug'].tasks[':id'].cancel.$post({ param, json: { reason } }));
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['org', slug] }); onClose(); },
  });
  const fields = fieldErrors(run.error);
  const c = COPY[kind];
  return (
    <Dialog open onClose={onClose} title={c.title} description={c.hint}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run.mutate(); }} noValidate>
        {run.isError && !Object.keys(fields).length && <Notice tone="danger">{errorMessage(run.error)}</Notice>}
        {targets.length > 0 && (
          <Field label={kind === 'reopen' ? 'Reopen into' : 'Send back to'} htmlFor="target">
            <Select id="target" value={to} onChange={(e) => setTo(e.target.value)}>
              {kind === 'reopen' && <option value="">Where it stopped</option>}
              {targets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Reason" htmlFor="reason" error={fields.reason}>
          <textarea id="reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus
            className="w-full rounded-lg bg-surface-1 border border-border-strong px-3 py-2 text-sm outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft resize-y" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
          <Button type="submit" variant={kind === 'cancel' ? 'danger' : 'primary'} loading={run.isPending} disabled={reason.trim().length < 3}>{c.button}</Button>
        </div>
      </form>
    </Dialog>
  );
}

const KIND_TEXT: Record<string, { verb: string; Icon: typeof CheckCheck; tone: string }> = {
  advance: { verb: 'passed', Icon: CheckCheck, tone: 'text-success' },
  complete: { verb: 'completed', Icon: CircleCheck, tone: 'text-success' },
  send_back: { verb: 'sent back', Icon: CornerUpLeft, tone: 'text-warning' },
  skip: { verb: 'skipped', Icon: SkipForward, tone: 'text-muted' },
  cancel: { verb: 'cancelled', Icon: Ban, tone: 'text-danger' },
  reopen: { verb: 'reopened', Icon: RotateCcw, tone: 'text-accent-text' },
};

/** FR-4.8 — every stage change with who, when and why. */
export function Timeline({ data }: { data: TaskDetail }) {
  const name = new Map(data.stages.map((s) => [s.id, s.name]));
  if (!data.transitions.length) return <p className="text-[13px] text-faint">No stage changes yet. The task is in its first stage.</p>;
  return (
    <ol className="space-y-3">
      {data.transitions.map((t) => {
        const k = KIND_TEXT[t.kind] ?? KIND_TEXT.advance!;
        const from = t.fromStageId ? name.get(t.fromStageId) ?? 'a removed stage' : '';
        const to = t.toStageId ? name.get(t.toStageId) ?? 'a removed stage' : '';
        return (
          <li key={t.id} className="flex gap-3">
            <k.Icon className={`size-4 mt-0.5 shrink-0 ${k.tone}`} aria-hidden />
            <div className="min-w-0 text-[13px]">
              <p>
                <b className="font-semibold">{t.actorName ?? 'Muster'}</b> {k.verb} {t.kind === 'complete' ? 'the task' : <b className="font-medium">{from}</b>}
                {to && t.kind !== 'complete' && t.kind !== 'skip' && <> → {to}</>}
                <span className="text-faint"> · {relativeTime(t.createdAt)}</span>
              </p>
              {t.reason && <p className="text-muted mt-0.5">“{t.reason}”</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
