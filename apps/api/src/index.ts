import { serve } from '@hono/node-server';
import { createApp } from './app';
import { createLimits } from './context';
import { openDatabase } from './db/client';
import { loadConfig } from './env';
import { memoryMailer } from './lib/mailer';
import { runTimerJobs } from './modules/time/service';

const config = loadConfig();
const database = openDatabase(config.databaseUrl);
await database.migrate();

if (config.env === 'production') {
  console.warn('⚠  No real email provider configured yet — emails are only logged.');
}

const app = createApp({ db: database.db, config, mailer: memoryMailer(), revokedSessions: new Set(), limits: createLimits() });

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Muster API on http://localhost:${info.port}  (db: ${database.kind}, env: ${config.env})`);
});

// FR-5.6: "Still working?" prompts, missed check-ins and the max-hours stop. Idempotent, so a skipped or doubled tick is harmless.
const timerJobs = setInterval(() => { runTimerJobs(database.db).catch((err) => console.error('timer jobs failed', err)); }, 60_000);
timerJobs.unref();

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  clearInterval(timerJobs);
  server.close();
  void database.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) process.on(sig, shutdown);
