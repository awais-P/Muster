import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import type { AppEnv, Deps } from './context';
import { AppError } from './lib/errors';
import { accountRoutes } from './modules/account/routes';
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
    console.error(err);
    return c.json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404));

  return app.route('/api/v1', api);
}

export type App = ReturnType<typeof createApp>;
