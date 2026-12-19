// Module 14 — organization settings (FR-14.1), data (FR-14.4/14.5), spreadsheet import (FR-14.3) and audit log (FR-14.2).
import { lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router';
import { Database, FileSpreadsheet, Gauge, ScrollText, SlidersHorizontal } from 'lucide-react';
import { atLeast } from '@muster/shared/client';
import { DataTab } from '../../components/admin/DataTab';
import { GeneralTab, ScoringTab, SettingsLoader } from '../../components/admin/GeneralSettings';
import { cx, Notice, Spinner } from '../../components/ui';
import { useShell } from './AppShell';

// The two heavier tabs load only when opened.
const ImportWizard = lazy(() => import('../../components/admin/ImportWizard').then((m) => ({ default: m.ImportWizard })));
const AuditLog = lazy(() => import('../../components/admin/AuditLog').then((m) => ({ default: m.AuditLog })));

const TABS = [
  { key: 'general', label: 'General', icon: SlidersHorizontal, admin: true, hint: 'Work hours, time zone, attendance and timers.' },
  { key: 'scoring', label: 'Scoring', icon: Gauge, admin: true, hint: 'How the Muster Score weighs each dimension.' },
  { key: 'data', label: 'Data', icon: Database, admin: true, hint: 'Retention, export and removing a former member’s personal data.' },
  { key: 'import', label: 'Import', icon: FileSpreadsheet, admin: false, hint: 'Bring tasks over from your spreadsheet.' },
  { key: 'audit', label: 'Audit log', icon: ScrollText, admin: true, hint: 'Every sensitive change: who, what and when.' },
] as const;
type Tab = (typeof TABS)[number]['key'];

export default function SettingsPage() {
  const { org } = useShell();
  const slug = org.slug;
  const isAdmin = atLeast(org.role, 'admin');
  const [params, setParams] = useSearchParams();
  // Supervisors can only import (into projects they manage).
  const tabs = TABS.filter((t) => isAdmin || !t.admin);
  const requested = params.get('tab') as Tab | null;
  const tab: Tab = tabs.find((t) => t.key === requested)?.key ?? tabs[0]!.key;
  const current = TABS.find((t) => t.key === tab)!;

  if (!atLeast(org.role, 'supervisor')) {
    return <div className="max-w-3xl mx-auto px-5 md:px-8 py-8"><Notice tone="warning">Only Owners and Admins can change organization settings.</Notice></div>;
  }

  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-[13px] text-muted mt-1">{current.hint}</p>
      </header>
      <div className="md:grid md:grid-cols-[200px_1fr] md:gap-8">
        <nav aria-label="Settings sections" className="mb-5 md:mb-0">
          <ul className="flex md:flex-col gap-1 overflow-x-auto md:sticky md:top-6" role="tablist">
            {tabs.map((t) => (
              <li key={t.key}>
                <button role="tab" aria-selected={tab === t.key} onClick={() => setParams(t.key === tabs[0]!.key ? {} : { tab: t.key }, { replace: true })}
                  className={cx('w-full flex items-center gap-2.5 h-9 px-3 rounded-lg text-[13.5px] whitespace-nowrap cursor-pointer transition-colors',
                    tab === t.key ? 'bg-accent-soft text-text font-medium' : 'text-muted hover:text-text hover:bg-surface-3')}>
                  <t.icon className={cx('size-4', tab === t.key ? 'text-accent-text' : 'text-faint')} aria-hidden />{t.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div role="tabpanel" aria-label={current.label} className="min-w-0">
          <Suspense fallback={<div className="py-16 grid place-items-center"><Spinner /></div>}>
            {tab === 'general' && <SettingsLoader slug={slug}>{(s) => <GeneralTab slug={slug} settings={s} />}</SettingsLoader>}
            {tab === 'scoring' && <SettingsLoader slug={slug}>{(s) => <ScoringTab slug={slug} settings={s} />}</SettingsLoader>}
            {tab === 'data' && <SettingsLoader slug={slug}>{(s) => <DataTab slug={slug} settings={s} isOwner={org.role === 'owner'} />}</SettingsLoader>}
            {tab === 'import' && <ImportWizard slug={slug} />}
            {tab === 'audit' && <AuditLog slug={slug} />}
          </Suspense>
        </div>
      </div>
    </div>
  );
}
