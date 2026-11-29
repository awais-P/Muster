import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, LoaderCircle, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { slugify } from '@muster/shared/client';
import { Logo } from '../../components/brand';
import { Button, cx, Field, Input, Notice, Select } from '../../components/ui';
import { api, errorMessage, fieldErrors, unwrap } from '../../lib/api';
import { WEEKDAYS } from '../../lib/format';
import { rememberOrg, sessionQuery, useSession } from '../../lib/queries';

const browserTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Karachi'; } catch { return 'Asia/Karachi'; } };

/** FR-1.2 — create an organization; the creator becomes its Owner. */
export default function CreateOrgPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: session } = useSession();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [timezone, setTimezone] = useState(browserTz);
  const [workDays, setWorkDays] = useState([1, 2, 3, 4, 5]);
  const [workStart, setWorkStart] = useState('09:00');
  const [workEnd, setWorkEnd] = useState('18:00');
  const [availability, setAvailability] = useState<{ state: 'idle' | 'checking' | 'ok' | 'taken'; reason?: string | null }>({ state: 'idle' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = fieldErrors(error);

  const zones = useMemo(() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['Asia/Karachi', 'UTC']; } }, []);
  useEffect(() => { if (!slugTouched) setSlug(slugify(name)); }, [name, slugTouched]);

  // Debounced availability check so typing does not fire a request per keystroke.
  useEffect(() => {
    if (slug.length < 3) { setAvailability({ state: 'idle' }); return; }
    setAvailability({ state: 'checking' });
    const t = setTimeout(async () => {
      try {
        const r = await unwrap(api.orgs['slug-available'].$get({ query: { slug } }));
        setAvailability({ state: r.available ? 'ok' : 'taken', reason: r.reason });
      } catch { setAvailability({ state: 'idle' }); }
    }, 350);
    return () => clearTimeout(t);
  }, [slug]);

  const toggleDay = (n: number) => setWorkDays((d) => (d.includes(n) ? d.filter((x) => x !== n) : [...d, n].sort()));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await unwrap(api.orgs.$post({ json: { name, slug, timezone, workDays, workStart, workEnd } }));
      await qc.invalidateQueries({ queryKey: sessionQuery.queryKey });
      rememberOrg(r.organization.slug);
      navigate(`/o/${r.organization.slug}`, { replace: true });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const hasOrgs = (session?.organizations.length ?? 0) > 0;

  return (
    <main className="min-h-full bg-glow px-4 py-10">
      <div className="max-w-xl mx-auto">
        <div className="flex items-center justify-between mb-8">
          <Logo />
          {hasOrgs && <Link to="/app" className="text-[13px] text-muted hover:text-text inline-flex items-center gap-1.5"><ArrowLeft className="size-4" />Back</Link>}
        </div>
        <div className="rounded-2xl bg-surface-1/90 border border-border p-7 shadow-2xl shadow-black/50">
          <p className="text-[12px] uppercase tracking-wider text-accent-text font-medium">Step 1 of 1</p>
          <h1 className="text-xl font-semibold tracking-tight mt-1">Create your organization</h1>
          <p className="text-[13.5px] text-muted mt-1.5">This is your team’s workspace. You can change these settings later.</p>

          <form onSubmit={submit} className="space-y-5 mt-6" noValidate>
            {error && !Object.keys(fields).length ? <Notice tone="danger">{errorMessage(error)}</Notice> : null}
            <Field label="Organization name" htmlFor="name" error={fields.name}>
              <Input id="name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Software House" invalid={!!fields.name} />
            </Field>
            <Field label="Workspace URL" htmlFor="slug" error={fields.slug ?? (availability.state === 'taken' ? availability.reason ?? 'Not available' : undefined)}
              hint={availability.state === 'ok' ? <span className="text-success">Available</span> : 'Lowercase letters, numbers and hyphens.'}>
              <div className="flex items-stretch rounded-lg border border-border-strong bg-surface-1 focus-within:border-accent focus-within:ring-3 focus-within:ring-accent-soft">
                <span className="pl-3 pr-1 flex items-center text-faint text-sm select-none">muster.app/o/</span>
                <input id="slug" value={slug} onChange={(e) => { setSlugTouched(true); setSlug(e.target.value.toLowerCase()); }}
                  className="flex-1 min-w-0 bg-transparent h-10 pr-2 text-sm outline-none" spellCheck={false} />
                <span className="pr-3 flex items-center">
                  {availability.state === 'checking' && <LoaderCircle className="size-4 animate-spin text-faint" />}
                  {availability.state === 'ok' && <Check className="size-4 text-success" />}
                  {availability.state === 'taken' && <X className="size-4 text-danger" />}
                </span>
              </div>
            </Field>
            <Field label="Time zone" htmlFor="timezone" hint="Used for working days, roll call and reports.">
              <Select id="timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                {zones.map((z) => <option key={z} value={z}>{z.replaceAll('_', ' ')}</option>)}
              </Select>
            </Field>
            <fieldset className="space-y-1.5">
              <legend className="text-[13px] font-medium text-muted mb-1.5">Working days</legend>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((d) => (
                  <button key={d.n} type="button" aria-pressed={workDays.includes(d.n)} onClick={() => toggleDay(d.n)}
                    className={cx('h-9 w-12 rounded-lg border text-[13px] font-medium cursor-pointer transition-colors',
                      workDays.includes(d.n) ? 'bg-accent-soft border-accent/50 text-accent-text' : 'bg-surface-1 border-border-strong text-muted hover:text-text')}>
                    {d.short}
                  </button>
                ))}
              </div>
              {fields.workDays && <p className="text-[12.5px] text-danger">Choose at least one day</p>}
            </fieldset>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Day starts" htmlFor="workStart" error={fields.workStart}>
                <Input id="workStart" type="time" value={workStart} onChange={(e) => setWorkStart(e.target.value)} />
              </Field>
              <Field label="Day ends" htmlFor="workEnd" error={fields.workEnd}>
                <Input id="workEnd" type="time" value={workEnd} onChange={(e) => setWorkEnd(e.target.value)} invalid={!!fields.workEnd} />
              </Field>
            </div>
            <Button type="submit" size="lg" className="w-full" loading={busy} disabled={availability.state === 'taken'}>Create organization</Button>
          </form>
        </div>
      </div>
    </main>
  );
}
