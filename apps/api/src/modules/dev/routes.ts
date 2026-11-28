import { Hono } from 'hono';
import type { AppEnv, Deps } from '../../context';

/** Development only: read the emails Muster "sent" (verification, reset, invitations). */
export const devRoutes = (deps: Deps) =>
  new Hono<AppEnv>().get('/mailbox', (c) => c.json({ mails: deps.mailer.recent?.() ?? [] }));
