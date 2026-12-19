// Module 12 — one place that creates notifications (FR-12.1), respects preferences (FR-12.4) and Do not disturb
// (FR-12.5), and pushes them live. Callers run it inside their own transaction.
import { and, eq, inArray, isNull, lt, max, ne, sql } from 'drizzle-orm';
import { NOTIFICATION_LOCKED, type NotificationType } from '@muster/shared';
import type { DB, Tx } from '../../db/client';
import { memberships, notificationPrefs, notifications, pipelineStages, projects, taskAssignments, teamMembers, teams, tasks, users } from '../../db/schema';
import type { Hub } from '../../realtime/hub';

export type Note = {
  orgId: string;
  to: (string | null | undefined)[];
  type: NotificationType;
  entityType: 'task' | 'bug' | 'time_request' | 'timesheet' | 'member';
  entityId: string;
  actorId: string | null;
  payload: Record<string, unknown>;
  /** Comes through Do not disturb (urgent task assignments). */
  urgent?: boolean;
};

/** The live push waits a moment so it lands after the caller's transaction has committed. */
const PUSH_DELAY_MS = 300;

export async function notify(tx: DB | Tx, hub: Hub | undefined, n: Note) {
  const ids = [...new Set(n.to.filter((x): x is string => !!x && x !== n.actorId))];
  if (!ids.length) return [];
  const [people, off] = await Promise.all([
    tx.select({ id: memberships.id, dndUntil: memberships.dndUntil }).from(memberships)
      .where(and(inArray(memberships.id, ids), eq(memberships.orgId, n.orgId), eq(memberships.status, 'active'))),
    NOTIFICATION_LOCKED.includes(n.type) ? Promise.resolve([]) : tx.select({ id: notificationPrefs.membershipId }).from(notificationPrefs)
      .where(and(inArray(notificationPrefs.membershipId, ids), eq(notificationPrefs.type, n.type), eq(notificationPrefs.inApp, false))),
  ]);
  const muted = new Set(off.map((o) => o.id));
  const now = new Date();
  const rows = people.filter((p) => !muted.has(p.id)).map((p) => {
    const held = !n.urgent && p.dndUntil && p.dndUntil > now;
    return { orgId: n.orgId, recipientId: p.id, type: n.type, entityType: n.entityType, entityId: n.entityId, actorId: n.actorId, payload: n.payload, deliverAt: held ? p.dndUntil! : now };
  });
  if (!rows.length) return [];
  await tx.insert(notifications).values(rows);
  const live = rows.filter((r) => r.deliverAt === now).map((r) => r.recipientId);
  if (hub && live.length) {
    const t = setTimeout(() => { for (const id of live) hub.emit(`user:${id}`, 'notification:new', { type: n.type }); }, PUSH_DELAY_MS);
    t.unref?.();
  }
  return rows.map((r) => r.recipientId);
}

/** A short description of a task for notification text and links. */
async function taskInfo(tx: DB | Tx, taskId: string) {
  const [t] = await tx.select({
    id: tasks.id, number: tasks.number, title: tasks.title, priority: tasks.priority, status: tasks.status, orgId: tasks.orgId,
    stageId: tasks.currentStageId, stage: pipelineStages.name, projectKey: projects.key,
  }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).innerJoin(pipelineStages, eq(pipelineStages.id, tasks.currentStageId))
    .where(eq(tasks.id, taskId)).limit(1);
  return t;
}
export const taskPayload = (t: { number: number; title: string; projectKey: string }, extra: Record<string, unknown> = {}) =>
  ({ key: `${t.projectKey}-${t.number}`, projectKey: t.projectKey, title: t.title, ...extra });

/**
 * "It is your turn": after a task moves (pass, skip, send-back, reopen, bug gate release), everyone with an open
 * assignment in its new stage hears about it. Urgent tasks come through Do not disturb.
 */
export async function notifyTurn(tx: DB | Tx, hub: Hub | undefined, taskId: string, actorId: string | null, kind: 'advance' | 'send_back' | 'reopen', reason?: string) {
  const t = await taskInfo(tx, taskId);
  if (!t || t.status === 'done' || t.status === 'cancelled' || t.status === 'blocked') return [];
  const [r] = await tx.select({ n: max(taskAssignments.round) }).from(taskAssignments).where(and(eq(taskAssignments.taskId, taskId), eq(taskAssignments.stageId, t.stageId)));
  const open = await tx.select({ id: taskAssignments.assigneeId }).from(taskAssignments)
    .where(and(eq(taskAssignments.taskId, taskId), eq(taskAssignments.stageId, t.stageId), eq(taskAssignments.round, r?.n ?? 1), inArray(taskAssignments.status, ['pending', 'in_progress'])));
  return notify(tx, hub, {
    orgId: t.orgId, to: open.map((o) => o.id), type: kind === 'send_back' ? 'task_sent_back' : 'task_assigned', entityType: 'task', entityId: t.id, actorId,
    payload: taskPayload(t, { stage: t.stage, ...(reason ? { reason } : {}), ...(kind === 'reopen' ? { reopened: true } : {}) }), urgent: t.priority === 'urgent',
  });
}

/** Someone was put on a stage of a task (now or ahead of time). */
export async function notifyAssigned(tx: DB | Tx, hub: Hub | undefined, taskId: string, stageId: string, people: string[], actorId: string) {
  const t = await taskInfo(tx, taskId);
  if (!t || !people.length) return [];
  const [s] = await tx.select({ name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.id, stageId)).limit(1);
  return notify(tx, hub, {
    orgId: t.orgId, to: people, type: 'task_assigned', entityType: 'task', entityId: t.id, actorId,
    payload: taskPayload(t, { stage: s?.name ?? '', now: stageId === t.stageId }), urgent: t.priority === 'urgent' && stageId === t.stageId,
  });
}

/**
 * Who reviews this person's time: their manager and the leads of their teams (Supervisors and above, active),
 * or the Owner/Admins when nobody else is set.
 */
export async function reviewersOf(tx: DB | Tx, orgId: string, memberId: string) {
  const [me] = await tx.select({ reportsTo: memberships.reportsToId }).from(memberships).where(eq(memberships.id, memberId)).limit(1);
  const leads = await tx.selectDistinct({ id: teams.leadId }).from(teamMembers).innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.membershipId, memberId), eq(teams.orgId, orgId)));
  const ids = [me?.reportsTo, ...leads.map((l) => l.id)].filter((x): x is string => !!x && x !== memberId);
  const ok = ids.length ? await tx.select({ id: memberships.id }).from(memberships)
    .where(and(inArray(memberships.id, ids), eq(memberships.status, 'active'), inArray(memberships.role, ['owner', 'admin', 'supervisor']))) : [];
  if (ok.length) return ok.map((o) => o.id);
  const admins = await tx.select({ id: memberships.id }).from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.status, 'active'), inArray(memberships.role, ['owner', 'admin']), ne(memberships.id, memberId)));
  return admins.map((a) => a.id);
}

/**
 * @mentions in a comment (FR-3.9): "@Full Name", or "@First" when only one active member has that first name.
 * Case-insensitive; the author is never notified.
 */
export async function mentionedIn(tx: DB | Tx, orgId: string, body: string) {
  if (!body.includes('@')) return [];
  const people = await tx.select({ id: memberships.id, name: users.fullName }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.status, 'active')));
  const text = body.toLowerCase();
  const at = (s: string) => new RegExp(`(^|[^\\p{L}\\p{N}_])@${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u').test(text);
  const firsts = new Map<string, number>();
  for (const p of people) { const f = p.name.trim().split(/\s+/)[0]!.toLowerCase(); firsts.set(f, (firsts.get(f) ?? 0) + 1); }
  return people.filter((p) => {
    const full = p.name.trim().toLowerCase(), first = full.split(/\s+/)[0]!;
    return at(full) || (firsts.get(first) === 1 && at(first));
  }).map((p) => p.id);
}

/** FR-12.2 retention: notifications older than 90 days are removed. */
export async function pruneNotifications(db: DB) {
  await db.delete(notifications).where(lt(notifications.createdAt, sql`now() - interval '90 days'`));
}

export const unreadCount = async (db: DB, memberId: string) => {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications)
    .where(and(eq(notifications.recipientId, memberId), isNull(notifications.readAt), sql`${notifications.deliverAt} <= now()`));
  return r?.n ?? 0;
};

/** Text for a bug notification: BTR number, title and the task it is on. */
export async function bugPayload(tx: DB | Tx, b: { number: number; title: string; taskId: string }) {
  const [t] = await tx.select({ number: tasks.number, projectKey: projects.key }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(eq(tasks.id, b.taskId)).limit(1);
  return { key: `BTR-${b.number}`, title: b.title, taskKey: t ? `${t.projectKey}-${t.number}` : null, projectKey: t?.projectKey ?? null, taskId: b.taskId };
}
