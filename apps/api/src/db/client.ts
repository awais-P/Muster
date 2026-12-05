import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { drizzle as drizzlePg, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { migrate as migratePg } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as schema from './schema';

export type DB = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];

export const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));

export type Database = { db: DB; migrate(): Promise<void>; close(): Promise<void>; kind: 'pglite' | 'postgres' };

/**
 * `url` empty            → PGlite on disk in ./.data/pglite (development default, no install)
 * `url` = "memory://"    → PGlite in memory (tests)
 * `url` = postgres://…   → real PostgreSQL via postgres.js
 */
export function openDatabase(url: string): Database {
  if (!url || url.startsWith('memory://')) {
    const dataDir = url ? undefined : '.data/pglite';
    if (dataDir) mkdirSync(dataDir, { recursive: true });
    // btree_gist backs the "time entries never overlap" EXCLUDE constraint (migration 0005).
    // Note: new PGlite(undefined, opts) ignores opts, so in-memory uses the options-only form.
    const client = dataDir ? new PGlite(dataDir, { extensions: { btree_gist } }) : new PGlite({ extensions: { btree_gist } });
    const db = drizzlePglite({ client, schema, casing: 'snake_case' }) as unknown as DB;
    // PGlite on disk does not survive a hard kill well (Windows dev restarts are hard kills).
    // Checkpointing often keeps the files consistent, so at worst the last few seconds are lost.
    const checkpoint = () => client.exec('CHECKPOINT').catch(() => undefined);
    const timer = dataDir ? setInterval(checkpoint, 30_000) : undefined;
    timer?.unref();
    return {
      db,
      kind: 'pglite',
      migrate: async () => { await migratePglite(db as never, { migrationsFolder: MIGRATIONS }); if (dataDir) await checkpoint(); },
      close: async () => { if (timer) clearInterval(timer); if (dataDir) await checkpoint(); await client.close(); },
    };
  }
  const client = postgres(url, { max: 10, idle_timeout: 30 });
  const db = drizzlePg({ client, schema, casing: 'snake_case' });
  return {
    db,
    kind: 'postgres',
    migrate: () => migratePg(db, { migrationsFolder: MIGRATIONS }),
    close: () => client.end(),
  };
}
