import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import type { AppEnv, Deps } from './context';
import { AppError } from './lib/errors';
import { accountRoutes } from './modules/account/routes';
import { bugRoutes } from './modules/bugs/routes';
import { attendanceRoutes } from './modules/attendance/routes';
import { dashboardRoutes } from './modules/dashboard/routes';
import { presenceRoutes } from './modules/presence/routes';
import { notificationRoutes } from './modules/notifications/routes';
import { insightRoutes } from './modules/insights/routes';
import { adminRoutes } from './modules/admin/routes';
import { roomRoutes } from './modules/rooms/routes';
import { authRoutes } from './modules/auth/routes';
import { devRoutes } from './modules/dev/routes';
import { orgInvitationRoutes, publicInvitationRoutes } from './modules/invitations/routes';
import { memberRoutes } from './modules/members/routes';
import { orgRoutes, orgScopedRoutes } from './modules/orgs/routes';
import { pipelineRoutes } from './modules/projects/pipeline-routes';
import { projectRoutes } from './modules/projects/routes';
import { myTaskRoutes, projectTaskRoutes, taskRoutes } from './modules/tasks/routes';
import { teamRoutes } from './modules/teams/routes';
import { timeRoutes } from './modules/time/routes';

export function createApp(deps: Deps) {
  const api = new Hono<AppEnv>()
    .route('/auth', authRoutes(deps))
    .route('/me', accountRoutes(deps))
    .route('/orgs', orgRoutes(deps))
    .route('/o/:slug/invitations', orgInvitationRoutes(deps))
    .route('/o/:slug/members', memberRoutes(deps))
    .route('/o/:slug/teams', teamRoutes(deps))
    .route('/o/:slug/pipelines', pipelineRoutes(deps))
    .route('/o/:slug/projects/:key/tasks', projectTaskRoutes(deps))
    .route('/o/:slug/projects', projectRoutes(deps))
    .route('/o/:slug/tasks', taskRoutes(deps))
    .route('/o/:slug/my-tasks', myTaskRoutes(deps))
    .route('/o/:slug/time', timeRoutes(deps))
    .route('/o/:slug/bugs', bugRoutes(deps))
    .route('/o/:slug/dashboard', dashboardRoutes(deps))
    .route('/o/:slug/rooms', roomRoutes(deps))
    .route('/o/:slug/presence', presenceRoutes(deps))
    .route('/o/:slug/attendance', attendanceRoutes(deps))
    .route('/o/:slug/notifications', notificationRoutes(deps))
    .route('/o/:slug/insights', insightRoutes(deps))
    .route('/o/:slug/admin', adminRoutes(deps))
    .route('/o/:slug', orgScopedRoutes(deps))
    .route('/invitations', publicInvitationRoutes(deps))
    .route('/dev', devRoutes(deps));

  const app = new Hono<AppEnv>();
  app.use('*', secureHeaders());
  app.use('*', compress());
  // The dev mailbox must never be reachable in production.
  if (deps.config.env === 'production') {
    app.all('/api/v1/dev/*', (c) => c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404));
  }
  app.get('/health', (c) => c.json({ ok: true }));

  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(err.toBody(), err.status);
    // Postgres codes that mean bad input, not a server fault: a malformed id in the URL (22P02) is simply
    // "not found"; a unique clash that slipped past a pre-check (23505) is a conflict.
    const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
    if (code === '22P02') return c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
    if (code === '23505') return c.json({ error: { code: 'CONFLICT', message: 'That already exists. Refresh and try again.' } }, 409);
    console.error(err);
    return c.json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404));

  return app.route('/api/v1', api);
}

export type App = ReturnType<typeof createApp>;
