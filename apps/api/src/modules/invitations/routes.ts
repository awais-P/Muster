import { and, desc, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { createInvitationSchema, grantableRoles, INVITE_TTL_DAYS, ROLE_LABEL, ROLE_RANK } from '@muster/shared';
import type { AppEnv, Deps } from '../../context';
import { invitations, memberships, organizations, teamMembers, teams, users } from '../../db/schema';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors';
import { validate } from '../../lib/validate';
import { requireAuth, requireMember } from '../../middleware/auth';

const inviteLink = (deps: Deps, token: string) => `${deps.config.appUrl}/invite/${token}`;
const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_, a: string, b: string, d: string) => a + '•'.repeat(Math.min(b.length, 6)) + d);

/** Conditions for an invitation that can still be used. */
const usable = (now: Date) => and(
  isNull(invitations.revokedAt),
  gt(invitations.expiresAt, now),
  or(and(eq(invitations.kind, 'email'), isNull(invitations.acceptedAt)), eq(invitations.kind, 'link')),
  or(isNull(invitations.maxUses), lt(invitations.useCount, invitations.maxUses)),
);

/** /o/:slug/invitations — creating, listing and revoking invitations (FR-1.4). Supervisors and above. */
export const orgInvitationRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .use('*', requireAuth(deps), requireMember(deps, 'supervisor'))
    .get('/', async (c) => {
      const { org, membership } = c.var.member;
      const seeAll = ROLE_RANK[membership.role] >= ROLE_RANK.admin;
      const rows = await deps.db
        .select({
          id: invitations.id, kind: invitations.kind, email: invitations.email, role: invitations.role,
          useCount: invitations.useCount, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt,
          invitedByName: users.fullName,
        })
        .from(invitations)
        .innerJoin(memberships, eq(memberships.id, invitations.invitedBy))
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(invitations.orgId, org.id), usable(new Date()), seeAll ? undefined : eq(invitations.invitedBy, membership.id)))
        .orderBy(desc(invitations.createdAt))
        .limit(200);
      return c.json({ invitations: rows });
    })

    .post('/', validate('json', createInvitationSchema), async (c) => {
      const { org, membership } = c.var.member;
      const input = c.req.valid('json');
      if (!grantableRoles(membership.role).includes(input.role)) {
        throw forbidden(`You can invite people as: ${grantableRoles(membership.role).map((r) => ROLE_LABEL[r]).join(', ')}`);
      }
      if (deps.limits.invite.isLimited(membership.id)) throw new AppError(429, 'RATE_LIMITED', 'Too many invitations in the last hour');
      deps.limits.invite.hit(membership.id);

      // FR-1.4: Supervisors invite Members into teams they lead; Admins may optionally pick any team.
      let teamName: string | null = null;
      if (input.teamId) {
        const [team] = await deps.db.select({ name: teams.name, leadId: teams.leadId }).from(teams)
          .where(and(eq(teams.id, input.teamId), eq(teams.orgId, org.id))).limit(1);
        if (!team) throw notFound('Team not found');
        if (membership.role === 'supervisor' && team.leadId !== membership.id) throw forbidden('You can only invite people into teams you lead');
        teamName = team.name;
      } else if (membership.role === 'supervisor') {
        throw forbidden('Choose one of the teams you lead for this invitation');
      }

      const email = input.kind === 'email' ? input.email! : null;
      if (email) {
        const [existing] = await deps.db.select({ id: memberships.id }).from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(memberships.orgId, org.id), eq(users.email, email), ne(memberships.status, 'left'))).limit(1);
        if (existing) throw conflict('This person is already a member', { email: 'Already a member' });
      }

      const token = randomToken();
      const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 3600_000);
      const invitation = await deps.db.transaction(async (tx) => {
        // Re-inviting the same email replaces the previous open invitation.
        if (email) {
          await tx.update(invitations).set({ revokedAt: new Date() }).where(and(
            eq(invitations.orgId, org.id), eq(invitations.email, email), eq(invitations.kind, 'email'),
            isNull(invitations.acceptedAt), isNull(invitations.revokedAt),
          ));
        }
        const [row] = await tx.insert(invitations).values({
          orgId: org.id, kind: input.kind, email, role: input.role, teamId: input.teamId ?? null, tokenHash: sha256(token),
          invitedBy: membership.id, maxUses: input.kind === 'email' ? 1 : null, expiresAt,
        }).returning({ id: invitations.id, kind: invitations.kind, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt });
        return row!;
      });

      const link = inviteLink(deps, token);
      if (email) {
        const [inviter] = await deps.db.select({ fullName: users.fullName }).from(users).where(eq(users.id, c.var.auth.userId)).limit(1);
        await deps.mailer.send({
          to: email,
          subject: `${inviter?.fullName ?? 'A colleague'} invited you to ${org.name} on Muster`,
          text: `You have been invited to join ${org.name}${teamName ? ` (${teamName})` : ''} on Muster as ${ROLE_LABEL[input.role]}.\n\nAccept: ${link}\n\nThe invitation expires in ${INVITE_TTL_DAYS} days.`,
          link,
        });
      }
      return c.json({ invitation, link }, 201);
    })

    .delete('/:id', async (c) => {
      const { org, membership } = c.var.member;
      const seeAll = ROLE_RANK[membership.role] >= ROLE_RANK.admin;
      const [row] = await deps.db.update(invitations).set({ revokedAt: new Date() })
        .where(and(
          eq(invitations.id, c.req.param('id')), eq(invitations.orgId, org.id), isNull(invitations.revokedAt),
          seeAll ? undefined : eq(invitations.invitedBy, membership.id),
        ))
        .returning({ id: invitations.id });
      if (!row) throw notFound('Invitation not found');
      return c.json({ ok: true });
    });

/** /invitations/:token — preview (public) and accept (signed in) (FR-1.5). */
export const publicInvitationRoutes = (deps: Deps) =>
  new Hono<AppEnv>()
    .get('/:token', async (c) => {
      const [row] = await deps.db
        .select({
          kind: invitations.kind, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt,
          teamName: teams.name, orgName: organizations.name, orgSlug: organizations.slug, invitedByName: users.fullName,
        })
        .from(invitations)
        .innerJoin(organizations, eq(organizations.id, invitations.orgId))
        .innerJoin(memberships, eq(memberships.id, invitations.invitedBy))
        .innerJoin(users, eq(users.id, memberships.userId))
        .leftJoin(teams, eq(teams.id, invitations.teamId))
        .where(and(eq(invitations.tokenHash, sha256(c.req.param('token'))), usable(new Date())))
        .limit(1);
      if (!row) throw new AppError(404, 'TOKEN_INVALID', 'This invitation is invalid, used or expired');
      return c.json({ invitation: { ...row, email: row.email ? maskEmail(row.email) : null } });
    })

    .post('/:token/accept', requireAuth(deps), async (c) => {
      const { userId } = c.var.auth;
      const now = new Date();
      const result = await deps.db.transaction(async (tx) => {
        const [inv] = await tx.select().from(invitations)
          .where(and(eq(invitations.tokenHash, sha256(c.req.param('token'))), usable(now)))
          .for('update')
          .limit(1);
        if (!inv) throw new AppError(404, 'TOKEN_INVALID', 'This invitation is invalid, used or expired');
        const [[user], [org]] = await Promise.all([
          tx.select().from(users).where(eq(users.id, userId)).limit(1),
          tx.select({ name: organizations.name, slug: organizations.slug }).from(organizations).where(eq(organizations.id, inv.orgId)).limit(1),
        ]);
        if (!user || !org) throw notFound();
        // BR-14 at accept time: the inviter must still be active, still allowed to grant this role and, for a
        // Supervisor, still lead the team. A removed or demoted Admin's old links stop working.
        const [inviter] = await tx.select({ role: memberships.role, status: memberships.status }).from(memberships).where(eq(memberships.id, inv.invitedBy)).limit(1);
        const leadOk = !inv.teamId || inviter?.role !== 'supervisor'
          || (await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.id, inv.teamId), eq(teams.leadId, inv.invitedBy))).limit(1)).length > 0;
        if (!inviter || inviter.status !== 'active' || !grantableRoles(inviter.role).includes(inv.role) || !leadOk) {
          throw new AppError(404, 'TOKEN_INVALID', 'This invitation is no longer valid. Ask for a new one.');
        }
        if (inv.kind === 'email' && inv.email !== user.email) {
          throw forbidden(`This invitation was sent to ${maskEmail(inv.email!)}. Sign in with that email to accept it.`);
        }

        const [existing] = await tx.select({ id: memberships.id, status: memberships.status }).from(memberships)
          .where(and(eq(memberships.orgId, inv.orgId), eq(memberships.userId, userId))).limit(1);
        if (existing?.status === 'active') return { org, alreadyMember: true };
        if (existing?.status === 'suspended') throw forbidden('Your membership in this organization is suspended. Ask an admin to restore it.');

        // Someone who left (or was removed) comes back on the new invitation's terms; the row is reused (one per user and org).
        const [joined] = existing
          ? await tx.update(memberships).set({ status: 'active', role: inv.role, reportsToId: null, joinedAt: now }).where(eq(memberships.id, existing.id)).returning({ id: memberships.id })
          : await tx.insert(memberships).values({ orgId: inv.orgId, userId, role: inv.role }).returning({ id: memberships.id });
        if (inv.teamId) await tx.insert(teamMembers).values({ teamId: inv.teamId, membershipId: joined!.id }).onConflictDoNothing();
        await tx.update(invitations).set({
          useCount: sql`${invitations.useCount} + 1`,
          ...(inv.kind === 'email' ? { acceptedAt: now } : {}),
        }).where(eq(invitations.id, inv.id));
        // The token reached this inbox, which proves the address (email invites only).
        if (inv.kind === 'email' && !user.emailVerifiedAt) {
          await tx.update(users).set({ emailVerifiedAt: now }).where(eq(users.id, userId));
        }
        return { org, alreadyMember: false };
      });
      return c.json({ organization: result.org, alreadyMember: result.alreadyMember });
    });
