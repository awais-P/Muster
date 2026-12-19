import { createBrowserRouter, Navigate, Outlet, useLocation, type RouteObject } from 'react-router';
import { FullPageSpinner } from './components/ui';
import { lastOrg, useSession } from './lib/queries';

/** Every page is its own chunk: the first load only downloads what the current screen needs. */
const page = (load: () => Promise<{ default: React.ComponentType }>): Pick<RouteObject, 'lazy'> => ({
  lazy: async () => ({ Component: (await load()).default }),
});

/** Signed-in area. Sends guests to /login and remembers where they were going. */
function RequireAuth() {
  const { data, isPending } = useSession();
  const loc = useLocation();
  if (isPending) return <FullPageSpinner />;
  if (!data) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <Outlet />;
}

/** Login / sign-up screens. Signed-in users are sent on. */
function GuestOnly() {
  const { data, isPending } = useSession();
  const loc = useLocation();
  if (isPending) return <FullPageSpinner />;
  if (data) return <Navigate to={safeNext(new URLSearchParams(loc.search).get('next')) ?? '/app'} replace />;
  return <Outlet />;
}

/** "/app" → the last organization used, the first one, or onboarding. */
function AppHome() {
  const { data, isPending } = useSession();
  if (isPending) return <FullPageSpinner />;
  if (!data) return <Navigate to="/login" replace />;
  const orgs = data.organizations;
  const remembered = lastOrg();
  const target = orgs.find((o) => o.slug === remembered) ?? orgs[0];
  return <Navigate to={target ? `/o/${target.slug}` : '/onboarding'} replace />;
}

export const safeNext = (next: string | null) => (next && next.startsWith('/') && !next.startsWith('//') ? next : null);

export const router = createBrowserRouter([
  { path: '/', ...page(() => import('./pages/landing/LandingPage')) },
  { path: '/app', Component: AppHome },
  {
    Component: GuestOnly,
    children: [
      { path: '/login', ...page(() => import('./pages/auth/LoginPage')) },
      { path: '/signup', ...page(() => import('./pages/auth/SignupPage')) },
      { path: '/forgot-password', ...page(() => import('./pages/auth/ForgotPasswordPage')) },
    ],
  },
  // Reachable signed in or out.
  { path: '/reset-password', ...page(() => import('./pages/auth/ResetPasswordPage')) },
  { path: '/verify-email', ...page(() => import('./pages/auth/VerifyEmailPage')) },
  { path: '/invite/:token', ...page(() => import('./pages/auth/InvitePage')) },
  ...(import.meta.env.DEV ? [{ path: '/dev/mailbox', ...page(() => import('./pages/dev/MailboxPage')) }] : []),
  {
    Component: RequireAuth,
    children: [
      { path: '/onboarding', ...page(() => import('./pages/app/CreateOrgPage')) },
      {
        path: '/o/:slug',
        ...page(() => import('./pages/app/AppShell')),
        children: [
          { index: true, ...page(() => import('./pages/app/HomePage')) },
          { path: 'members', ...page(() => import('./pages/app/MembersPage')) },
          { path: 'teams', ...page(() => import('./pages/app/TeamsPage')) },
          { path: 'projects', ...page(() => import('./pages/app/ProjectsPage')) },
          { path: 'pipelines', ...page(() => import('./pages/app/PipelinesPage')) },
          { path: 'p/:key', ...page(() => import('./pages/app/ProjectPage')) },
          { path: 'my-tasks', ...page(() => import('./pages/app/MyTasksPage')) },
          { path: 'time', ...page(() => import('./pages/app/TimePage')) },
          { path: 'bugs', ...page(() => import('./pages/app/BugsPage')) },
          { path: 'dashboard', ...page(() => import('./pages/app/DashboardPage')) },
          { path: 'dashboard/m/:id', ...page(() => import('./pages/app/MemberDashboardPage')) },
          { path: 'rooms', ...page(() => import('./pages/app/RoomsPage')) },
          { path: 'rooms/:id', ...page(() => import('./pages/app/RoomPage')) },
          { path: 'attendance', ...page(() => import('./pages/app/AttendancePage')) },
          { path: 'insights', ...page(() => import('./pages/app/InsightsPage')) },
          { path: 'settings', ...page(() => import('./pages/app/SettingsPage')) },
          { path: 'account', ...page(() => import('./pages/app/AccountPage')) },
        ],
      },
    ],
  },
  { path: '*', ...page(() => import('./pages/NotFoundPage')) },
]);
