// /o/:slug/presence — Module 9: everyone's state (FR-9.1, 9.5, 9.6) and my manual status (FR-9.2).
import { and, eq, gt } from 'drizzle-orm';
import { Hono } from 'hono';
import { setStatusSchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { memberships, notifications } from '../../db/schema';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { presenceOf } from './service';

export const presenceRoutes = (deps: Deps) => {
  const { db, hub } = deps;
  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))
    /** States only — never task names or timer lengths (FR-9.6); Supervisors get those from the dashboard. */
    .get('/', async (c) => c.json({ members: await presenceOf(db, hub, c.var.member.org.id) }))
    .put('/status', validate('json', setStatusSchema), async (c) => {
      const { org, membership } = c.var.member;
      const b = c.req.valid('json');
      const at = (min: number | null | undefined) => (min ? new Date(Date.now() + min * 60_000) : null);
      await db.update(memberships).set({
        ...(b.text !== undefined ? { statusText: b.text || null, statusExpiresAt: b.text ? at(b.textMinutes) : null } : {}),
        ...(b.dndMinutes !== undefined ? { dndUntil: at(b.dndMinutes) } : {}),
      }).where(and(eq(memberships.id, membership.id), eq(memberships.orgId, org.id)));
      hub.touch(org.id, membership.id);
      if (b.dndMinutes !== undefined) {
        // FR-12.5: ending (or shortening) Do not disturb releases what was held for it.
        const until = at(b.dndMinutes) ?? new Date();
        const released = await db.update(notifications).set({ deliverAt: until })
          .where(and(eq(notifications.recipientId, membership.id), gt(notifications.deliverAt, until))).returning({ id: notifications.id });
        if (released.length && !b.dndMinutes) hub.emit(`user:${membership.id}`, 'notification:new', { released: released.length });
      }
      const [me] = await presenceOf(db, hub, org.id, [membership.id]);
      return c.json({ presence: me! });
    });
};
