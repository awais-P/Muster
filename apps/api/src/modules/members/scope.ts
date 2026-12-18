import { sql } from 'drizzle-orm';
import { atLeast, type Role } from '@muster/shared';
import type { DB, Tx } from '../../db/client';
import { rowsOf } from '../../lib/sql';

/**
 * FR-2.5 Supervisor scope: everyone below the supervisor in the reporting line (any depth)
 * plus every member of a team they lead. One recursive query; UNION (not UNION ALL) stops
 * on cycles. Returns null for Owner/Admin, meaning "the whole organization".
 */
export async function scopeOf(db: DB | Tx, orgId: string, me: { id: string; role: Role }): Promise<Set<string> | null> {
  if (atLeast(me.role, 'admin')) return null;
  if (me.role !== 'supervisor') return new Set();
  const res = await db.execute(sql`
    WITH RECURSIVE below AS (
      SELECT id FROM memberships WHERE org_id = ${orgId} AND reports_to_id = ${me.id}
      UNION
      SELECT m.id FROM memberships m JOIN below b ON m.reports_to_id = b.id
    )
    , s AS (
      SELECT id FROM below
      UNION
      SELECT tm.membership_id AS id FROM team_members tm JOIN teams t ON t.id = tm.team_id
      WHERE t.org_id = ${orgId} AND t.lead_id = ${me.id}
    )
    -- Owners and Admins are never managed by a Supervisor, whatever team or reporting line they sit in.
    SELECT s.id FROM s JOIN memberships m ON m.id = s.id WHERE m.role NOT IN ('owner', 'admin')`);
  const ids = new Set(rowsOf<{ id: string }>(res).map((r) => r.id));
  ids.delete(me.id);
  return ids;
}

export const inScope = (scope: Set<string> | null, membershipId: string) => scope === null || scope.has(membershipId);

/** True when making `managerId` the manager of `memberId` would create a loop (FR-2.4). */
export async function wouldCreateCycle(db: DB | Tx, memberId: string, managerId: string): Promise<boolean> {
  if (memberId === managerId) return true;
  const res = await db.execute(sql`
    WITH RECURSIVE up AS (
      SELECT id, reports_to_id FROM memberships WHERE id = ${managerId}
      UNION
      SELECT m.id, m.reports_to_id FROM memberships m JOIN up ON m.id = up.reports_to_id
    )
    SELECT 1 AS hit FROM up WHERE id = ${memberId} LIMIT 1`);
  return rowsOf(res).length > 0;
}
