import { serve } from '@hono/node-server';
import { createApp } from './app';
import { createLimits } from './context';
import { openDatabase } from './db/client';
import { loadConfig } from './env';
import { memoryMailer } from './lib/mailer';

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

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  server.close();
  void database.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) process.on(sig, shutdown);
