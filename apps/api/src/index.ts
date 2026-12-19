import { serve } from '@hono/node-server';
import { createApp } from './app';
import { createLimits } from './context';
import { openDatabase } from './db/client';
import { loadConfig } from './env';
import { memoryMailer } from './lib/mailer';
import { runDayEnd } from './modules/attendance/service';
import { pruneNotifications } from './modules/notifications/service';
import { purgeRetention } from './modules/admin/service';
import { loadRevokedSessions } from './modules/auth/service';
import { startPresence } from './modules/presence/service';
import { runTimerJobs } from './modules/time/service';
import { Hub } from './realtime/hub';
import { attachSockets } from './realtime/socket';

const config = loadConfig();
const database = openDatabase(config.databaseUrl);
await database.migrate();

if (config.env === 'production') {
  console.warn('⚠  No real email provider configured yet — emails are only logged.');
}

const hub = new Hub();
const deps = { db: database.db, config, mailer: memoryMailer(), revokedSessions: new Set<string>(), limits: createLimits(), hub };
await loadRevokedSessions(deps);
// Re-read every 5 minutes: adds revocations made elsewhere and drops ones whose tokens have expired anyway.
const revokedReload = setInterval(() => { loadRevokedSessions(deps).catch((err) => console.error('revoked sessions reload failed', err)); }, 5 * 60_000);
revokedReload.unref();
const app = createApp(deps);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Muster API on http://localhost:${info.port}  (db: ${database.kind}, env: ${config.env})`);
});

attachSockets(server as unknown as import('node:http').Server, deps);
const stopPresence = startPresence(database.db, hub);

// FR-5.6 "Still working?" prompts, missed check-ins and the max-hours stop; FR-10.3 day-end close.
// Idempotent, so a skipped or doubled tick is harmless.
let ticks = 0;
const timerJobs = setInterval(() => {
  runTimerJobs(database.db)
    .then((r) => { for (const [m, orgId] of r.touched) { hub.emit(`user:${m}`, 'timer'); hub.touch(orgId, m); } })
    .then(() => runDayEnd(database.db, hub))
    .then(() => (++ticks % 60 === 1 ? Promise.all([pruneNotifications(database.db), purgeRetention(database.db)]) : undefined)) // hourly: FR-12.2, FR-14.5
    .catch((err) => console.error('jobs failed', err));
}, 60_000);
timerJobs.unref();

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  clearInterval(timerJobs);
  clearInterval(revokedReload);
  stopPresence();
  server.close();
  void database.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) process.on(sig, shutdown);
