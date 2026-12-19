// FR-14.1: organization settings — work hours, time zone, attendance, timers (General) and score weights (Scoring).
import { useMemo, useState, type ReactNode } from 'react';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, RotateCcw } from 'lucide-react';
import { DEFAULT_SCORE_WEIGHTS, SCORE_DIMENSIONS, SCORE_LABEL, type ScoreWeights } from '@muster/shared/client';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { Button, Card, CardHeader, cx, Field, Input, Notice, Spinner } from '../ui';

const fetchSettings = (slug: string) => unwrap(api.o[':slug'].admin.settings.$get({ param: { slug } }));
export type OrgSettingsView = Awaited<ReturnType<typeof fetchSettings>>['settings'];
export const settingsQuery = (slug: string) => queryOptions({ queryKey: ['org', slug, 'admin', 'settings'], queryFn: () => fetchSettings(slug) });

type Patch = Partial<Omit<OrgSettingsView, 'scoreWeights'> & { scoreWeights: ScoreWeights }>;

/** Saves a patch; time zone and hours feed many screens, so the session and every org query refresh. */
export function useSaveSettings(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (json: Patch) => unwrap(api.o[':slug'].admin.settings.$patch({ param: { slug }, json })),
    onSuccess: (r) => {
      qc.setQueryData(settingsQuery(slug).queryKey, { settings: r.settings });
      if (r.changed.length) { void qc.invalidateQueries({ queryKey: ['session'] }); void qc.invalidateQueries({ queryKey: ['org', slug] }); }
    },
  });
}

export function SettingsLoader({ slug, children }: { slug: string; children: (s: OrgSettingsView) => ReactNode }) {
  const q = useQuery(settingsQuery(slug));
  if (q.isPending) return <div className="py-16 grid place-items-center"><Spinner /></div>;
  if (q.isError) return <Notice tone="danger">{errorMessage(q.error)}</Notice>;
  return <>{children(q.data.settings)}</>;
}

const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']] as const;
const zones = (() => { try { return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'); } catch { return []; } })();

function Toggle({ id, checked, onChange, label, hint }: { id: string; checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label htmlFor={id} className="flex items-start gap-3 cursor-pointer">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-4 accent-[var(--color-accent)] cursor-pointer" />
      <span><span className="text-[13.5px] font-medium">{label}</span><span className="block text-[12.5px] text-faint">{hint}</span></span>
    </label>
  );
}

/** Only fields that differ from the saved settings are sent (and logged). */
function diff<T extends Record<string, unknown>>(saved: T, draft: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(draft) as (keyof T)[]) if (JSON.stringify(saved[k]) !== JSON.stringify(draft[k])) out[k] = draft[k];
  return out;
}

export function GeneralTab({ slug, settings }: { slug: string; settings: OrgSettingsView }) {
  const initial = useMemo(() => ({
    name: settings.name, timezone: settings.timezone, workDays: settings.workDays, workStart: settings.workStart, workEnd: settings.workEnd,
    lateAfterMinutes: settings.lateAfterMinutes, checkinIntervalMinutes: settings.checkinIntervalMinutes, maxTimerHours: settings.maxTimerHours,
    disconnectAutopause: settings.disconnectAutopause, allowManualTime: settings.allowManualTime,
  }), [settings]);
  const [f, setF] = useState(initial);
  const save = useSaveSettings(slug);
  const patch = diff(initial, f);
  const dirty = Object.keys(patch).length > 0;
  const fe = fieldErrors(save.error);
  const num = (k: 'lateAfterMinutes' | 'checkinIntervalMinutes' | 'maxTimerHours') => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value === '' ? 0 : Math.round(Number(e.target.value)) });

  return (
    <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate(patch); }}>
      <Card>
        <CardHeader title="Organization" description="Name and the time zone every work day, report and timesheet week follows." />
        <div className="grid sm:grid-cols-2 gap-4 px-5 pb-5">
          <Field label="Name" htmlFor="st-name" error={fe.name}><Input id="st-name" value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} invalid={!!fe.name} /></Field>
          <Field label="Time zone" htmlFor="st-tz" error={fe.timezone} hint="IANA name, e.g. Asia/Karachi">
            <Input id="st-tz" list="st-tz-list" value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} invalid={!!fe.timezone} autoComplete="off" />
            <datalist id="st-tz-list">{zones.map((z) => <option key={z} value={z} />)}</datalist>
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader title="Work hours and attendance" description="Used for late arrivals, early leave, absences and the automatic day-end clock-out." />
        <div className="px-5 pb-5 space-y-4">
          <div>
            <p className="text-[13px] font-medium text-muted mb-1.5">Working days</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Working days">
              {DAYS.map(([d, label]) => {
                const on = f.workDays.includes(d);
                return (
                  <button key={d} type="button" aria-pressed={on} onClick={() => setF({ ...f, workDays: on ? f.workDays.filter((x) => x !== d) : [...f.workDays, d].sort((a, b) => a - b) })}
                    className={cx('h-8 w-12 rounded-lg text-[13px] border cursor-pointer', on ? 'bg-accent-soft border-accent/40 text-text font-medium' : 'border-border-strong text-faint hover:text-text')}>
                    {on && <Check className="inline size-3 mr-0.5 -mt-0.5" aria-hidden />}{label}
                  </button>
                );
              })}
            </div>
            {fe.workDays && <p className="text-[12.5px] text-danger mt-1">{fe.workDays}</p>}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            <Field label="Work starts" htmlFor="st-start" error={fe.workStart}><Input id="st-start" type="time" value={f.workStart} onChange={(e) => setF({ ...f, workStart: e.target.value })} /></Field>
            <Field label="Work ends" htmlFor="st-end" error={fe.workEnd}><Input id="st-end" type="time" value={f.workEnd} onChange={(e) => setF({ ...f, workEnd: e.target.value })} invalid={!!fe.workEnd} /></Field>
            <Field label="Grace period (minutes)" htmlFor="st-grace" error={fe.lateAfterMinutes} hint="Late after start + grace">
              <Input id="st-grace" type="number" min={0} max={240} value={f.lateAfterMinutes} onChange={num('lateAfterMinutes')} invalid={!!fe.lateAfterMinutes} />
            </Field>
          </div>
          <p className="text-[12.5px] text-faint">Changes apply at once: anyone clocking in after you save is measured against the new hours. Days already recorded keep their marks.</p>
        </div>
      </Card>

      <Card>
        <CardHeader title="Timers" description="How task timers behave for everyone." />
        <div className="px-5 pb-5 space-y-4">
          <div className="grid grid-cols-2 gap-4 max-w-lg">
            <Field label="“Still working?” every (minutes)" htmlFor="st-checkin" error={fe.checkinIntervalMinutes}>
              <Input id="st-checkin" type="number" min={15} max={480} value={f.checkinIntervalMinutes} onChange={num('checkinIntervalMinutes')} invalid={!!fe.checkinIntervalMinutes} />
            </Field>
            <Field label="Stop a timer after (hours)" htmlFor="st-max" error={fe.maxTimerHours}>
              <Input id="st-max" type="number" min={1} max={24} value={f.maxTimerHours} onChange={num('maxTimerHours')} invalid={!!fe.maxTimerHours} />
            </Field>
          </div>
          <Toggle id="st-manual" checked={!f.allowManualTime} onChange={(v) => setF({ ...f, allowManualTime: !v })}
            label="Timer-only mode" hint="Members cannot request forgotten time; only time tracked with a running timer counts." />
          <Toggle id="st-auto" checked={f.disconnectAutopause} onChange={(v) => setF({ ...f, disconnectAutopause: v })}
            label="Pause timers when the app disconnects" hint="A timer stops when the member’s last tab or device goes offline." />
        </div>
      </Card>

      <SaveBar dirty={dirty} pending={save.isPending} saved={save.isSuccess && !dirty} error={save.isError && !Object.keys(fe).length ? errorMessage(save.error) : null} onReset={() => { setF(initial); save.reset(); }} />
    </form>
  );
}

function SaveBar({ dirty, pending, saved, error, onReset, blocked }: { dirty: boolean; pending: boolean; saved: boolean; error: string | null; onReset: () => void; blocked?: boolean }) {
  return (
    <div className="flex items-center justify-end gap-3">
      {error && <p className="text-[13px] text-danger mr-auto">{error}</p>}
      {saved && <p className="text-[13px] text-success flex items-center gap-1"><Check className="size-4" />Saved</p>}
      {dirty && <Button type="button" variant="ghost" onClick={onReset}>Discard</Button>}
      <Button type="submit" loading={pending} disabled={!dirty || blocked}>Save changes</Button>
    </div>
  );
}

export function ScoringTab({ slug, settings }: { slug: string; settings: OrgSettingsView }) {
  const [w, setW] = useState<ScoreWeights>(settings.scoreWeights);
  const save = useSaveSettings(slug);
  const sum = SCORE_DIMENSIONS.reduce((s, d) => s + (w[d] || 0), 0);
  const dirty = JSON.stringify(w) !== JSON.stringify(settings.scoreWeights);
  const fe = fieldErrors(save.error);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (dirty && sum === 100) save.mutate({ scoreWeights: w }); }} className="space-y-6">
      <Card>
        <CardHeader title="Muster Score weights" description="How much each dimension counts in the composite score. The breakdown is always shown next to it."
          action={<Button type="button" size="sm" variant="ghost" onClick={() => setW(DEFAULT_SCORE_WEIGHTS)}><RotateCcw className="size-3.5" />Defaults</Button>} />
        <div className="px-5 pb-5 space-y-3">
          {SCORE_DIMENSIONS.map((d) => (
            <div key={d} className="grid grid-cols-[1fr_auto] sm:grid-cols-[180px_1fr_auto] items-center gap-x-4 gap-y-1">
              <label htmlFor={`sw-${d}`} className="text-[13.5px]">{SCORE_LABEL[d]}</label>
              <input type="range" min={0} max={100} step={5} value={w[d]} aria-label={`${SCORE_LABEL[d]} weight`} onChange={(e) => setW({ ...w, [d]: Number(e.target.value) })}
                className="hidden sm:block accent-[var(--color-accent)] cursor-pointer" />
              <div className="flex items-center gap-1.5">
                <Input id={`sw-${d}`} type="number" min={0} max={100} value={w[d]} onChange={(e) => setW({ ...w, [d]: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) })} className="w-20 h-8 text-right" />
                <span className="text-faint text-[13px]">%</span>
              </div>
            </div>
          ))}
          <div className={cx('flex items-center justify-between border-t border-border pt-3 text-[13.5px] font-medium', sum === 100 ? 'text-success' : 'text-warning')}>
            <span>Total</span>
            <span className="tabular-nums" aria-live="polite">{sum}% {sum === 100 ? '✓' : `— must be 100 (${sum > 100 ? `${sum - 100} over` : `${100 - sum} to go`})`}</span>
          </div>
          {fe.scoreWeights && <p className="text-[12.5px] text-danger">{fe.scoreWeights}</p>}
          <p className="text-[12.5px] text-faint">A weight of 0 hides that dimension from the composite but it is still shown on the scorecard.</p>
        </div>
      </Card>
      <SaveBar dirty={dirty} pending={save.isPending} saved={save.isSuccess && !dirty} error={save.isError && !fe.scoreWeights ? errorMessage(save.error) : null}
        onReset={() => { setW(settings.scoreWeights); save.reset(); }} blocked={sum !== 100} />
    </form>
  );
}
