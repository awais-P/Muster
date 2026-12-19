// Module 13 — /o/:slug/insights: scorecards and rankings (FR-13.1–13.4) and team reports (FR-13.5).
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { atLeast, insightsQuerySchema, reportQuerySchema } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { organizations, teams } from '../../db/schema';
import { forbidden } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';
import { scopeOf } from '../members/scope';
import { scorecards, teamReport, weightsOf, type Scorecard } from './service';

/** Scores move slowly; one computation serves every viewer in the org for a minute. */
const CACHE_MS = 60_000;

export const insightRoutes = (deps: Deps) => {
  const { db } = deps;
  const cache = new Map<string, { at: number; cards: Promise<Scorecard[]> }>();
  const orgRow = async (id: string) =>
    (await db.select({ settings: organizations.settings, timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, id)).limit(1))[0]!;
  const cardsFor = (orgId: string, settings: Parameters<typeof scorecards>[2], days: number) => {
    const key = `${orgId}:${days}:${JSON.stringify(settings.scoreWeights ?? {})}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.cards;
    const cards = scorecards(db, orgId, settings, days);
    cache.set(key, { at: Date.now(), cards });
    cards.catch(() => cache.delete(key));
    if (cache.size > 500) cache.clear();
    return cards;
  };

  return new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps))

    /**
     * Scorecards over a rolling window (30 days, or 7 for "top this week"). Members get only their own (BR-17);
     * Supervisors get their scope; Owner/Admins everyone. Every number is the same one the member sees (FR-13.4).
     */
    .get('/scorecards', validate('query', insightsQuerySchema), async (c) => {
      const { org, membership } = c.var.member;
      const days = c.req.valid('query').days ?? 30;
      const o = await orgRow(org.id);
      const [cards, scope] = await Promise.all([cardsFor(org.id, o.settings, days), scopeOf(db, org.id, membership)]);
      const me = cards.find((x) => x.memberId === membership.id) ?? null;
      const visible = scope === null ? cards : cards.filter((x) => scope.has(x.memberId));
      return c.json({
        days, from: new Date(Date.now() - days * 86_400_000).toISOString(), weights: weightsOf(o.settings),
        me, members: atLeast(membership.role, 'supervisor') ? visible : [], canRank: atLeast(membership.role, 'supervisor'),
      });
    })

    /** Team report (FR-13.5): Supervisors see the teams they lead; Owner/Admins any team or the whole org. */
    .get('/reports', validate('query', reportQuerySchema), async (c) => {
      const { org, membership } = c.var.member;
      if (!atLeast(membership.role, 'supervisor')) throw forbidden('Team reports are for Supervisors and above');
      const { teamId, weeks = 12 } = c.req.valid('query');
      const admin = atLeast(membership.role, 'admin');
      const all = await db.select({ id: teams.id, name: teams.name, leadId: teams.leadId }).from(teams).where(eq(teams.orgId, org.id)).orderBy(teams.name);
      const mine = admin ? all : all.filter((t) => t.leadId === membership.id);
      if (teamId && !mine.some((t) => t.id === teamId)) throw forbidden('You can only see reports for teams you lead');
      const ids = teamId ? [teamId] : admin ? null : mine.map((t) => t.id);
      const o = await orgRow(org.id);
      const report = await teamReport(db, org.id, o.timezone, ids, weeks);
      return c.json({ teams: mine.map(({ id, name }) => ({ id, name })), teamId: teamId ?? null, allTeams: admin, ...report });
    });
};
