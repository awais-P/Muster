import type { DB, Tx } from '../db/client';
import { activityLog } from '../db/schema';

export type AuditEntry = {
  orgId: string;
  actorId: string | null;
  action: string; // e.g. member.role_changed, team.created
  entityType: 'member' | 'team' | 'org' | 'invitation' | 'project' | 'task' | 'time' | 'bug' | 'room' | 'attendance';
  entityId: string;
  changes?: Record<string, unknown>;
};

/** Append-only audit trail (spec §3.9.5). Call inside the same transaction as the change. */
export const audit = (db: DB | Tx, e: AuditEntry) => db.insert(activityLog).values({ ...e, changes: e.changes ?? null });
