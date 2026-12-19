import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Bug, CalendarCheck, ChartColumn, Check, ChevronsUpDown, Clock, DoorOpen, FolderKanban, Gauge, House, ListChecks, LogOut, Menu as MenuIcon, Plus, Settings, UserRound, Users, UsersRound, X,
} from 'lucide-react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { atLeast, ROLE_LABEL, type Role } from '@muster/shared/client';
import { LogoMark } from '../../components/brand';
import { Menu, MenuItem } from '../../components/overlays';
import { ClockWidget } from '../../components/attendance';
import { StatusMenu } from '../../components/presence';
import { NotificationBell } from '../../components/notifications';
import { TimerPill } from '../../components/timer';
import { Avatar, Badge, Button, cx, FullPageSpinner } from '../../components/ui';
import { api, errorMessage, setAccessToken, unwrap } from '../../lib/api';
import { rememberOrg, useSession, type OrgSummary, type Session } from '../../lib/queries';
import { useConnected, useRealtime, useToasts } from '../../lib/realtime';

export type ShellContext = { org: OrgSummary; session: Session };
export const useShell = () => useOutletContext<ShellContext>();

type NavDef = { to?: string; label: string; icon: ReactNode; minRole?: Role; soon?: boolean };

export default function AppShell() {
  const { slug = '' } = useParams();
  const { data: session, isPending } = useSession();
  const [navOpen, setNavOpen] = useState(false);
  const org = session?.organizations.find((o) => o.slug === slug);

  useEffect(() => { if (org) rememberOrg(org.slug); }, [org]);
  const { pathname } = useLocation();
  useEffect(() => { setNavOpen(false); }, [pathname]);
  const qc = useQueryClient();
  useRealtime(org ? org.slug : '', qc);

  if (isPending) return <FullPageSpinner />;
  if (!session || !org) {
    return (
      <div className="h-full grid place-items-center p-6 text-center">
        <div>
          <p className="text-lg font-semibold">Organization not found</p>
          <p className="text-muted text-[13px] mt-1">It does not exist or you are not a member.</p>
          <Link to="/app" className="inline-block mt-4"><Button>Go to my workspace</Button></Link>
        </div>
      </div>
    );
  }

  const base = `/o/${org.slug}`;
  const nav: NavDef[] = [
    { to: base, label: 'Home', icon: <House /> },
    { to: `${base}/dashboard`, label: 'Dashboard', icon: <Gauge />, minRole: 'supervisor' },
    { to: `${base}/my-tasks`, label: 'My tasks', icon: <ListChecks /> },
    { to: `${base}/projects`, label: 'Projects', icon: <FolderKanban /> },
    { to: `${base}/bugs`, label: 'Bugs', icon: <Bug /> },
    { to: `${base}/time`, label: 'Time', icon: <Clock /> },
    { to: `${base}/rooms`, label: 'Rooms', icon: <DoorOpen /> },
    { to: `${base}/attendance`, label: 'Attendance', icon: <CalendarCheck /> },
    { to: `${base}/insights`, label: 'Insights', icon: <ChartColumn /> },
    { to: `${base}/teams`, label: 'Teams', icon: <UsersRound /> },
    { to: `${base}/members`, label: 'Members', icon: <Users /> },
    { to: `${base}/settings`, label: 'Settings', icon: <Settings />, minRole: 'admin' },
  ];

  const sidebar = (
    <div className="h-full flex flex-col bg-surface-1 border-r border-border">
      <div className="p-3 border-b border-border space-y-2">
        <div className="flex items-center gap-1.5">
          <div className="flex-1 min-w-0"><OrgSwitcher current={org} orgs={session.organizations} /></div>
          <div className="hidden md:block"><NotificationBell slug={org.slug} /></div>
        </div>
        <TimerPill slug={org.slug} />
        <ClockWidget slug={org.slug} />
        <StatusMenu slug={org.slug} me={org.membershipId} />
      </div>
      <nav className="flex-1 overflow-y-auto p-2.5 space-y-0.5" aria-label="Main">
        {nav.filter((n) => !n.minRole || atLeast(org.role, n.minRole)).map((n) =>
          n.to && !n.soon ? (
            <NavLink key={n.label} to={n.to} end={n.to === base} className={({ isActive }) => cx(
              'flex items-center gap-3 h-9 px-2.5 rounded-lg text-[13.5px] [&_svg]:size-4.5 transition-colors',
              isActive ? 'bg-accent-soft text-text font-medium [&_svg]:text-accent-text' : 'text-muted hover:text-text hover:bg-surface-3',
            )}>
              {n.icon}{n.label}
            </NavLink>
          ) : (
            <div key={n.label} aria-disabled className="flex items-center gap-3 h-9 px-2.5 rounded-lg text-[13.5px] text-faint [&_svg]:size-4.5 cursor-default">
              {n.icon}<span className="flex-1">{n.label}</span><Badge className="h-5 text-[10.5px]">Soon</Badge>
            </div>
          ),
        )}
      </nav>
      <div className="p-2.5 border-t border-border"><UserMenu session={session} base={base} /></div>
    </div>
  );

  return (
    <div data-shell className="h-full md:grid md:grid-cols-[252px_1fr]">
      <aside data-print-hide className="hidden md:block h-full">{sidebar}</aside>

      {navOpen && (
        <div className="md:hidden fixed inset-0 z-40 flex">
          <div className="w-[272px] max-w-[85vw] h-full shadow-2xl">{sidebar}</div>
          <button className="flex-1 bg-black/60" aria-label="Close menu" onClick={() => setNavOpen(false)} />
        </div>
      )}

      <div className="h-full flex flex-col min-w-0">
        <header data-print-hide className="md:hidden flex items-center gap-3 h-14 px-4 border-b border-border bg-surface-1">
          <button onClick={() => setNavOpen((o) => !o)} aria-label="Open menu" className="p-1.5 -ml-1.5 rounded-md text-muted hover:text-text">
            {navOpen ? <X className="size-5" /> : <MenuIcon className="size-5" />}
          </button>
          <LogoMark size={24} />
          <span className="font-medium truncate flex-1">{org.name}</span>
          <div className="max-w-[45%]"><TimerPill slug={org.slug} compact /></div>
          <NotificationBell slug={org.slug} align="right" />
        </header>
        {!session.user.emailVerified && <div data-print-hide><VerifyBanner email={session.user.email} /></div>}
        <main className="flex-1 overflow-y-auto">
          <Outlet context={{ org, session } satisfies ShellContext} />
        </main>
        <Toaster />
      </div>
    </div>
  );
}

function OrgSwitcher({ current, orgs }: { current: OrgSummary; orgs: OrgSummary[] }) {
  const navigate = useNavigate();
  return (
    <Menu trigger={({ toggle, open, id }) => (
      <button onClick={toggle} aria-expanded={open} aria-controls={id} aria-haspopup="menu"
        className="w-full flex items-center gap-2.5 p-1.5 rounded-lg hover:bg-surface-3 text-left cursor-pointer">
        <span className="size-8 rounded-lg bg-gradient-to-br from-[#7c3aed] to-[#4c1d95] grid place-items-center font-semibold text-white text-sm shrink-0">
          {current.name.charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-[13.5px] truncate">{current.name}</span>
          <span className="block text-[11.5px] text-faint">{ROLE_LABEL[current.role]}</span>
        </span>
        <ChevronsUpDown className="size-4 text-faint" />
      </button>
    )}>
      {(close) => (
        <>
          <p className="px-2.5 pt-1 pb-1.5 text-[11px] uppercase tracking-wider text-faint">Organizations</p>
          {orgs.map((o) => (
            <MenuItem key={o.id} active={o.slug === current.slug} onSelect={() => { close(); navigate(`/o/${o.slug}`); }}>
              <span className="flex-1 truncate">{o.name}</span>
              {o.slug === current.slug && <Check className="size-4 text-accent-text" />}
            </MenuItem>
          ))}
          <div className="h-px bg-border my-1.5" />
          <MenuItem onSelect={() => { close(); navigate('/onboarding'); }}><Plus className="size-4 text-muted" />Create organization</MenuItem>
        </>
      )}
    </Menu>
  );
}

function UserMenu({ session, base }: { session: Session; base: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  async function signOut() {
    try { await unwrap(api.auth.logout.$post()); } catch { /* signed out locally anyway */ }
    setAccessToken(null);
    qc.clear();
    navigate('/login', { replace: true });
  }
  return (
    <Menu className="bottom-full mb-1.5 mt-0" trigger={({ toggle, open, id }) => (
      <button onClick={toggle} aria-expanded={open} aria-controls={id} aria-haspopup="menu"
        className="w-full flex items-center gap-2.5 p-1.5 rounded-lg hover:bg-surface-3 text-left cursor-pointer">
        <Avatar name={session.user.fullName} size={30} />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium truncate">{session.user.fullName}</span>
          <span className="block text-[11.5px] text-faint truncate">{session.user.email}</span>
        </span>
      </button>
    )}>
      {(close) => (
        <>
          <MenuItem onSelect={() => { close(); navigate(`${base}/account`); }}><UserRound className="size-4 text-muted" />Account and devices</MenuItem>
          <MenuItem danger onSelect={() => { close(); void signOut(); }}><LogOut className="size-4" />Sign out</MenuItem>
        </>
      )}
    </Menu>
  );
}

function VerifyBanner({ email }: { email: string }) {
  const resend = useMutation({ mutationFn: () => unwrap(api.auth['resend-verification'].$post()) });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 bg-warning-soft border-b border-warning/20 text-[13px]">
      <span className="text-warning font-medium">Verify your email</span>
      <span className="text-text/80">We sent a link to {email}.</span>
      <span className="flex-1" />
      {resend.isSuccess ? <span className="text-success">Sent again ✓</span>
        : resend.isError ? <span className="text-danger">{errorMessage(resend.error)}</span>
        : <Button variant="ghost" size="sm" loading={resend.isPending} onClick={() => resend.mutate()}>Resend email</Button>}
      {import.meta.env.DEV && <Link to="/dev/mailbox" target="_blank" className="text-accent-text hover:underline text-[12.5px]">Dev mailbox</Link>}
    </div>
  );
}

/** Socket-driven notices (removed from a room, knock answered) and a quiet "reconnecting" hint. */
function Toaster() {
  const toasts = useToasts();
  const connected = useConnected();
  const [grace, setGrace] = useState(true);
  useEffect(() => { const t = setTimeout(() => setGrace(false), 8000); return () => clearTimeout(t); }, []);
  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-2 pointer-events-none" aria-live="polite">
      {!connected && !grace && <div className="rounded-lg bg-surface-2 border border-border px-3 py-1.5 text-[12px] text-muted shadow-lg">Reconnecting…</div>}
      {toasts.map((t) => <div key={t.id} className="pointer-events-auto rounded-lg bg-surface-2 border border-border-strong px-3.5 py-2.5 text-[13px] shadow-2xl shadow-black/50 max-w-80">{t.text}</div>)}
    </div>
  );
}
