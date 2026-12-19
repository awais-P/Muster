// Module 14 — /o/:slug/admin: settings (FR-14.1), audit log (FR-14.2), spreadsheet import (FR-14.3),
// export (FR-14.4) and personal-data removal (FR-14.5). Billing (FR-14.6) is Phase 5.
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { atLeast, auditQuerySchema, eraseMemberSchema, exportQuerySchema, importSchema, orgSettingsSchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { organizations } from '../../db/schema';
import { audit } from '../../lib/audit';
import { AppError, forbidden } from '../../lib/errors';
import { RateLimiter } from '../../lib/rate-limit';
import { partsIn } from '../../lib/tz';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { assertCanManage, loadProject } from '../projects/routes';
import { eraseMember, exportAll, exportTable, formerMembers, readSettings, runImport, searchAudit, toCsv, updateSettings } from './service';

export const adminRoutes = (deps: Deps) => {
  const { db } = deps;
  // FR-14.4 deviation: no email provider yet, so exports are served directly; one per minute per org and file.
  const exportLimit = new RateLimiter(1, 60_000);
  const adminOnly = (role: string) => { if (!atLeast(role as 'member', 'admin')) throw forbidden('Only Owners and Admins can do that'); };

  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    .get('/settings', async (c) => {
      const { org, membership } = c.var.member;
      adminOnly(membership.role);
      return c.json({ settings: await readSettings(db, org.id) });
    })
    .patch('/settings', validate('json', orgSettingsSchema), async (c) => {
      const { org, membership } = c.var.member;
      adminOnly(membership.role);
      return c.json(await db.transaction((tx) => updateSettings(tx, org.id, membership.id, c.req.valid('json'))));
    })

    .get('/audit', validate('query', auditQuerySchema), async (c) => {
      const { org, membership } = c.var.member;
      adminOnly(membership.role);
      const [o] = await db.select({ tz: organizations.timezone }).from(organizations).where(eq(organizations.id, org.id)).limit(1);
      return c.json(await searchAudit(db, org.id, o!.tz, c.req.valid('query')));
    })

    /** Supervisors may import into projects they manage; nothing is written on a dry run. */
    .post('/import/:projectKey', validate('json', importSchema), async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'supervisor')) throw forbidden('Only Supervisors and Admins can import tasks');
      const input = c.req.valid('json');
      return c.json(await db.transaction(async (tx) => {
        const p = await loadProject(tx, org.id, c.req.param('projectKey'));
        await assertCanManage(tx, membership, p);
        return runImport(tx, org, membership.id, p, input);
      }));
    })

    /** FR-14.4: Owner only. JSON = everything; CSV = one table. Secrets are never included. */
    .get('/export', validate('query', exportQuerySchema), async (c) => {
      const { org, membership } = c.var.member;
      if (membership.role !== 'owner') throw forbidden('Only the Owner can export organization data');
      const q = c.req.valid('query');
      const key = `${org.id}:${q.format}:${q.table ?? '*'}`;
      if (exportLimit.isLimited(key)) throw new AppError(429, 'RATE_LIMITED', 'One export per minute. Try again shortly.');
      exportLimit.hit(key);
      const stamp = partsIn(new Date(), 'UTC').date;
      let body: string, type: string, name: string;
      if (q.format === 'csv' && q.table) {
        body = '\uFEFF' + toCsv(await exportTable(db, org.id, q.table));
        type = 'text/csv; charset=utf-8';
        name = `muster-${org.slug}-${q.table}-${stamp}.csv`;
      } else {
        body = JSON.stringify({ exportedAt: new Date().toISOString(), format: 'muster-export-v1', ...(await exportAll(db, org.id)) });
        type = 'application/json; charset=utf-8';
        name = `muster-${org.slug}-${stamp}.json`;
      }
      await audit(db, { orgId: org.id, actorId: membership.id, action: 'org.exported', entityType: 'org', entityId: org.id, changes: { format: q.format, table: q.table ?? 'all' } });
      return c.body(body, 200, { 'content-type': type, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' });
    })

    .get('/members/former', async (c) => {
      const { org, membership } = c.var.member;
      adminOnly(membership.role);
      return c.json({ members: await formerMembers(db, org.id) });
    })

    /** FR-14.5: remove a former member's personal data; their work records stay. */
    .post('/members/:id/erase', validate('json', eraseMemberSchema), async (c) => {
      const { org, membership } = c.var.member;
      adminOnly(membership.role);
      const r = await db.transaction((tx) => eraseMember(tx, org.id, membership.id, c.req.param('id'), c.req.valid('json').confirmName));
      for (const id of r.revoked) deps.revokedSessions.add(id);
      return c.json({ ok: true, anonymized: r.anonymized, removed: r.removed });
    });
};
