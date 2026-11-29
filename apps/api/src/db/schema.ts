// Database schema — Module 1 (organizations, identity, access).
// Mirrors the data dictionary in docs/Muster_Scope_Document.docx §3.9.5.
// Deviations are recorded in docs/IMPORTANT_NOTES.md (decision log).
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, smallint, text, time, timestamp, uniqueIndex, uuid, varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { newId } from '../lib/ids';

const id = () => uuid().primaryKey().$defaultFn(newId);
const ts = () => timestamp({ withTimezone: true, mode: 'date' });
const createdAt = () => ts().notNull().defaultNow();

export const memberRole = pgEnum('member_role', ['owner', 'admin', 'supervisor', 'member']);
export const membershipStatus = pgEnum('membership_status', ['invited', 'active', 'suspended', 'left']);
export const inviteKind = pgEnum('invite_kind', ['email', 'link']);
export const emailTokenPurpose = pgEnum('email_token_purpose', ['verify_email', 'reset_password']);

export type OrgSettings = { checklistDismissed?: boolean };

export const organizations = pgTable('organizations', {
  id: id(),
  name: varchar({ length: 120 }).notNull(),
  slug: varchar({ length: 60 }).notNull().unique(),
  timezone: varchar({ length: 64 }).notNull().default('Asia/Karachi'),
  workDays: smallint().array().notNull().default(sql`'{1,2,3,4,5}'::smallint[]`),
  workStart: time().notNull().default('09:00'),
  workEnd: time().notNull().default('18:00'),
  lateAfterMinutes: smallint().notNull().default(15),
  checkinIntervalMinutes: smallint().notNull().default(120),
  disconnectAutopause: boolean().notNull().default(false),
  maxTimerHours: smallint().notNull().default(10),
  allowManualTime: boolean().notNull().default(true),
  settings: jsonb().$type<OrgSettings>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: createdAt(),
});

export const users = pgTable('users', {
  id: id(),
  email: varchar({ length: 254 }).notNull().unique(),
  passwordHash: text(),
  fullName: varchar({ length: 120 }).notNull(),
  avatarUrl: text(),
  emailVerifiedAt: ts(),
  lastLoginAt: ts(),
  createdAt: createdAt(),
  updatedAt: createdAt(),
}, (t) => [check('users_email_lowercase', sql`${t.email} = lower(${t.email})`)]);

export const authSessions = pgTable('auth_sessions', {
  id: id(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  refreshTokenHash: varchar({ length: 64 }).notNull().unique(),
  prevTokenHash: varchar({ length: 64 }),
  rotatedAt: ts(),
  userAgent: text(),
  ip: varchar({ length: 64 }),
  /** "Keep me signed in": false keeps the refresh cookie as a browser-session cookie across rotations. */
  persistent: boolean().notNull().default(true),
  createdAt: createdAt(),
  lastUsedAt: createdAt(),
  expiresAt: ts().notNull(),
  revokedAt: ts(),
}, (t) => [index('auth_sessions_user_idx').on(t.userId), index('auth_sessions_prev_idx').on(t.prevTokenHash)]);

export const memberships = pgTable('memberships', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: memberRole().notNull().default('member'),
  jobTitle: varchar({ length: 80 }),
  reportsToId: uuid().references((): AnyPgColumn => memberships.id, { onDelete: 'set null' }),
  status: membershipStatus().notNull().default('active'),
  statusText: varchar({ length: 100 }),
  statusExpiresAt: ts(),
  dndUntil: ts(),
  lastSeenAt: ts(),
  joinedAt: createdAt(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('memberships_org_user_uq').on(t.orgId, t.userId),
  uniqueIndex('memberships_one_owner_uq').on(t.orgId).where(sql`${t.role} = 'owner'`),
  index('memberships_user_idx').on(t.userId),
  check('memberships_not_self_manager', sql`${t.reportsToId} IS NULL OR ${t.reportsToId} <> ${t.id}`),
]);

// ── Module 2: teams ──
export const teams = pgTable('teams', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  name: varchar({ length: 80 }).notNull(),
  description: text(),
  leadId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('teams_org_name_uq').on(t.orgId, sql`lower(${t.name})`), index('teams_lead_idx').on(t.leadId)]);

export const teamMembers = pgTable('team_members', {
  teamId: uuid().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  membershipId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  addedAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.teamId, t.membershipId] }), index('team_members_membership_idx').on(t.membershipId)]);

export const invitations = pgTable('invitations', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  kind: inviteKind().notNull(),
  email: varchar({ length: 254 }),
  role: memberRole().notNull(),
  teamId: uuid().references(() => teams.id, { onDelete: 'set null' }),
  tokenHash: varchar({ length: 64 }).notNull().unique(),
  invitedBy: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  maxUses: integer(),
  useCount: integer().notNull().default(0),
  expiresAt: ts().notNull(),
  acceptedAt: ts(),
  revokedAt: ts(),
  createdAt: createdAt(),
}, (t) => [
  index('invitations_org_idx').on(t.orgId, t.createdAt),
  uniqueIndex('invitations_open_email_uq').on(t.orgId, t.email).where(sql`${t.kind} = 'email' AND ${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
  check('invitations_email_required', sql`${t.kind} = 'link' OR ${t.email} IS NOT NULL`),
  check('invitations_not_owner', sql`${t.role} <> 'owner'`),
]);

export const emailTokens = pgTable('email_tokens', {
  id: id(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  purpose: emailTokenPurpose().notNull(),
  tokenHash: varchar({ length: 64 }).notNull().unique(),
  expiresAt: ts().notNull(),
  usedAt: ts(),
  createdAt: createdAt(),
}, (t) => [index('email_tokens_user_idx').on(t.userId, t.purpose)]);

export type User = typeof users.$inferSelect;
export type Organization = typeof organizations.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export type Invitation = typeof invitations.$inferSelect;

// ── Audit trail (spec §3.9.5 activity_log). Append-only; the viewer arrives with Module 14. ──
export const activityLog = pgTable('activity_log', {
  id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  actorId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  action: varchar({ length: 60 }).notNull(),
  entityType: varchar({ length: 20 }).notNull(),
  entityId: uuid().notNull(),
  changes: jsonb().$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, (t) => [index('activity_log_org_idx').on(t.orgId, t.id), index('activity_log_entity_idx').on(t.entityType, t.entityId)]);

export type Team = typeof teams.$inferSelect;
