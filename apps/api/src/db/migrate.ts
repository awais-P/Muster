import { loadConfig } from '../env';
import { openDatabase } from './client';

const database = openDatabase(loadConfig().databaseUrl);
await database.migrate();
console.log(`Migrations applied (${database.kind}).`);
await database.close();
