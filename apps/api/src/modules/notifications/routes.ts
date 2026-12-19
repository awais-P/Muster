// Module 12 — /o/:slug/notifications: inbox (FR-12.2) and preferences (FR-12.4).
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { markReadSchema, NOTIFICATION_LOCKED, NOTIFICATION_TYPES, notificationPrefSchema, notificationsQuerySchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { memberships, notificationPrefs, notifications, users } from '../../db/schema';
import { badRequest } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { unreadCount } from './service';

const PAGE = 30;

export const notificationRoutes = (deps: Deps) => {
  const { db } = deps;
  return new Hono<AppEnv>()
    .use(requireAuth(deps), requireMember(deps))

    /** Newest first, 30 per page; held (Do not disturb) ones appear once their time comes. */
    .get('/', validate('query', notificationsQuerySchema), async (c) => {
      const { membership } = c.var.member;
      const { before } = c.req.valid('query');
      const rows = await db.select({
        id: notifications.id, type: notifications.type, entityType: notifications.entityType, entityId: notifications.entityId,
        payload: notifications.payload, readAt: notifications.readAt, at: notifications.deliverAt, actorName: users.fullName,
      }).from(notifications)
        .leftJoin(memberships, eq(memberships.id, notifications.actorId)).leftJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(notifications.recipientId, membership.id), sql`${notifications.deliverAt} <= now()`,
          before ? lt(notifications.deliverAt, new Date(before)) : undefined))
        .orderBy(desc(notifications.deliverAt), desc(notifications.id)).limit(PAGE + 1);
      return c.json({ notifications: rows.slice(0, PAGE), more: rows.length > PAGE, unread: await unreadCount(db, membership.id) });
    })

    /** Cheap badge count (polled as a safety net next to the live push). */
    .get('/unread', async (c) => c.json({ unread: await unreadCount(db, c.var.member.membership.id) }))

    .post('/read', validate('json', markReadSchema), async (c) => {
      const { membership } = c.var.member;
      const { ids, all } = c.req.valid('json');
      await db.update(notifications).set({ readAt: new Date() })
        .where(and(eq(notifications.recipientId, membership.id), isNull(notifications.readAt), sql`${notifications.deliverAt} <= now()`,
          all ? undefined : inArray(notifications.id, ids!)));
      deps.hub.emit(`user:${membership.id}`, 'notification:read'); // other devices update their badge
      return c.json({ unread: await unreadCount(db, membership.id) });
    })

    .get('/prefs', async (c) => {
      const { membership } = c.var.member;
      const saved = await db.select().from(notificationPrefs).where(eq(notificationPrefs.membershipId, membership.id));
      const byType = new Map(saved.map((p) => [p.type, p]));
      return c.json({
        prefs: NOTIFICATION_TYPES.map((type) => ({ type, inApp: byType.get(type)?.inApp ?? true, email: byType.get(type)?.email ?? false, locked: NOTIFICATION_LOCKED.includes(type) })),
        emailAvailable: false, // FR-12.3: emails start with the real email provider (pilot checklist)
      });
    })

    .put('/prefs', validate('json', notificationPrefSchema), async (c) => {
      const { membership } = c.var.member;
      const { type, inApp, email } = c.req.valid('json');
      if (!inApp && NOTIFICATION_LOCKED.includes(type)) throw badRequest('Assignment and send-back notifications cannot be switched off');
      await db.insert(notificationPrefs).values({ membershipId: membership.id, type, inApp, email })
        .onConflictDoUpdate({ target: [notificationPrefs.membershipId, notificationPrefs.type], set: { inApp, email } });
      return c.json({ ok: true });
    });
};
