// Database schema — Module 1 (organizations, identity, access).
// Mirrors the data dictionary in docs/Muster_Scope_Document.docx §3.9.5.
// Deviations are recorded in docs/IMPORTANT_NOTES.md (decision log).
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, customType, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, smallint, text, time, timestamp, uniqueIndex, uuid, varchar,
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

// ── Modules 3–4: pipelines, projects, sections, tasks ──
export const stageKind = pgEnum('stage_kind', ['work', 'review', 'qa', 'approval', 'done']);
export const projectStatus = pgEnum('project_status', ['active', 'on_hold', 'archived']);
export const taskPriority = pgEnum('task_priority', ['low', 'medium', 'high', 'urgent']);
export const taskStatus = pgEnum('task_status', ['open', 'in_progress', 'blocked', 'done', 'cancelled']);
export const assignmentStatus = pgEnum('assignment_status', ['pending', 'in_progress', 'passed', 'sent_back', 'skipped']);
export const transitionKind = pgEnum('transition_kind', ['advance', 'send_back', 'skip', 'complete', 'reopen', 'cancel']);

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export const pipelines = pgTable('pipelines', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  name: varchar({ length: 80 }).notNull(),
  description: text(),
  isDefault: boolean().notNull().default(false),
  isArchived: boolean().notNull().default(false),
  createdBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, (t) => [
  index('pipelines_org_idx').on(t.orgId),
  uniqueIndex('pipelines_one_default_uq').on(t.orgId).where(sql`${t.isDefault}`),
]);

export const pipelineStages = pgTable('pipeline_stages', {
  id: id(),
  pipelineId: uuid().notNull().references(() => pipelines.id, { onDelete: 'cascade' }),
  name: varchar({ length: 60 }).notNull(),
  position: smallint().notNull(),
  kind: stageKind().notNull(),
  requiredPasses: smallint().notNull().default(1),
  canSendBack: boolean().notNull().default(false),
  sendBackToId: uuid().references((): AnyPgColumn => pipelineStages.id, { onDelete: 'set null' }),
  defaultAssigneeId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  separateDuties: boolean().notNull().default(false),
  blockOnOpenBugs: boolean().notNull().default(false),
  /** The Bug Fix stage: skipped automatically when the task has no open bug reports (FR-4.7). */
  skipWhenNoBugs: boolean().notNull().default(false),
  color: varchar({ length: 7 }),
}, (t) => [uniqueIndex('pipeline_stages_position_uq').on(t.pipelineId, t.position)]);

export const projects = pgTable('projects', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  teamId: uuid().references(() => teams.id, { onDelete: 'set null' }),
  pipelineId: uuid().notNull().references(() => pipelines.id),
  key: varchar({ length: 10 }).notNull(),
  name: varchar({ length: 120 }).notNull(),
  description: text(),
  status: projectStatus().notNull().default('active'),
  /** Next task number (ERP-1, ERP-2 …); bumped atomically with UPDATE … RETURNING. */
  nextNumber: integer().notNull().default(1),
  createdBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('projects_org_key_uq').on(t.orgId, t.key)]);

export const sections = pgTable('sections', {
  id: id(),
  projectId: uuid().notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: varchar({ length: 80 }).notNull(),
  position: smallint().notNull(),
}, (t) => [uniqueIndex('sections_project_name_uq').on(t.projectId, sql`lower(${t.name})`)]);

export const tasks = pgTable('tasks', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  projectId: uuid().notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sectionId: uuid().references(() => sections.id, { onDelete: 'set null' }),
  number: integer().notNull(),
  externalRef: varchar({ length: 40 }),
  title: varchar({ length: 200 }).notNull(),
  description: text(),
  priority: taskPriority().notNull().default('medium'),
  status: taskStatus().notNull().default('open'),
  currentStageId: uuid().notNull().references(() => pipelineStages.id),
  dueAt: ts(),
  estimateMinutes: integer(),
  trackedSeconds: bigint({ mode: 'number' }).notNull().default(0),
  sendBackCount: integer().notNull().default(0),
  version: integer().notNull().default(1),
  createdBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: createdAt(),
  completedAt: ts(),
  search: tsvector().generatedAlwaysAs(sql`to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(external_ref, ''))`),
}, (t) => [
  uniqueIndex('tasks_project_number_uq').on(t.projectId, t.number),
  index('tasks_list_idx').on(t.orgId, t.projectId, t.currentStageId, t.status),
  index('tasks_ref_idx').on(t.orgId, t.externalRef),
  index('tasks_search_idx').using('gin', t.search),
  check('tasks_estimate_positive', sql`${t.estimateMinutes} IS NULL OR ${t.estimateMinutes} > 0`),
]);

export const taskAssignments = pgTable('task_assignments', {
  id: id(),
  taskId: uuid().notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  stageId: uuid().notNull().references(() => pipelineStages.id, { onDelete: 'cascade' }),
  assigneeId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  round: smallint().notNull().default(1),
  status: assignmentStatus().notNull().default('pending'),
  assignedBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  assignedAt: createdAt(),
  startedAt: ts(),
  completedAt: ts(),
  trackedSeconds: bigint({ mode: 'number' }).notNull().default(0),
}, (t) => [
  uniqueIndex('task_assignments_uq').on(t.taskId, t.stageId, t.assigneeId, t.round),
  index('task_assignments_assignee_idx').on(t.assigneeId, t.status),
]);

export const taskComments = pgTable('task_comments', {
  id: id(),
  taskId: uuid().notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  authorId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  body: text().notNull(),
  createdAt: createdAt(),
  editedAt: ts(),
  deletedAt: ts(),
}, (t) => [index('task_comments_task_idx').on(t.taskId, t.createdAt)]);

/** Append-only history of every stage change (FR-4.8). Source of bounce-back and cycle-time metrics. */
export const taskTransitions = pgTable('task_transitions', {
  id: id(),
  taskId: uuid().notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  fromStageId: uuid().references(() => pipelineStages.id, { onDelete: 'set null' }),
  toStageId: uuid().references(() => pipelineStages.id, { onDelete: 'set null' }),
  kind: transitionKind().notNull(),
  reason: text(),
  actorId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, (t) => [
  index('task_transitions_task_idx').on(t.taskId, t.createdAt),
  check('task_transitions_reason_required', sql`${t.kind} NOT IN ('send_back', 'skip', 'cancel', 'reopen') OR ${t.reason} IS NOT NULL OR ${t.actorId} IS NULL`),
]);

export type Pipeline = typeof pipelines.$inferSelect;
export type PipelineStage = typeof pipelineStages.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Task = typeof tasks.$inferSelect;

// ── Module 5: time tracking ──
export const timeSource = pgEnum('time_source', ['timer', 'manual']);
export const timeEndReason = pgEnum('time_end_reason', ['pause', 'stop', 'switch_task', 'checkin_missed', 'disconnect', 'max_hours', 'day_end', 'supervisor']);
export const requestKind = pgEnum('request_kind', ['task_time', 'clock_in', 'clock_out']);
export const requestStatus = pgEnum('request_status', ['pending', 'approved', 'rejected']);
export const timesheetStatus = pgEnum('timesheet_status', ['open', 'submitted', 'approved', 'rejected']);

/**
 * One continuous block of work: Start/Resume → Pause/Stop. Times come from the server clock.
 * DB rules: one running entry per person (partial unique) and no overlaps (EXCLUDE, added in the migration).
 */
export const timeEntries = pgTable('time_entries', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  membershipId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  taskId: uuid().notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  assignmentId: uuid().references(() => taskAssignments.id, { onDelete: 'set null' }),
  startedAt: ts().notNull().defaultNow(),
  endedAt: ts(),
  durationSeconds: integer().generatedAlwaysAs(sql`(extract(epoch from (ended_at - started_at)))::integer`),
  source: timeSource().notNull().default('timer'),
  endReason: timeEndReason(),
  note: varchar({ length: 280 }),
  /** "Still working?" asked at; cleared when the member confirms. */
  promptedAt: ts(),
  confirmedAt: ts(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('time_entries_one_running_uq').on(t.membershipId).where(sql`${t.endedAt} IS NULL`),
  index('time_entries_member_idx').on(t.orgId, t.membershipId, t.startedAt),
  index('time_entries_task_idx').on(t.taskId),
  check('time_entries_order', sql`${t.endedAt} IS NULL OR ${t.endedAt} >= ${t.startedAt}`),
]);

/** Forgotten time / corrections, applied only after a supervisor approves (FR-5.8). */
export const timeRequests = pgTable('time_requests', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  kind: requestKind().notNull().default('task_time'),
  membershipId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  taskId: uuid().references(() => tasks.id, { onDelete: 'cascade' }),
  timeEntryId: uuid().references(() => timeEntries.id, { onDelete: 'set null' }),
  requestedStart: ts().notNull(),
  requestedEnd: ts().notNull(),
  reason: text().notNull(),
  status: requestStatus().notNull().default('pending'),
  reviewedBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  reviewedAt: ts(),
  reviewNote: text(),
  createdAt: createdAt(),
}, (t) => [
  index('time_requests_org_status_idx').on(t.orgId, t.status),
  check('time_requests_range', sql`${t.requestedEnd} > ${t.requestedStart}`),
  check('time_requests_no_self_review', sql`${t.reviewedBy} IS NULL OR ${t.reviewedBy} <> ${t.membershipId}`),
]);

/** A member's week (Monday start, organization time zone). Approved weeks are read-only (FR-5.10). */
export const timesheets = pgTable('timesheets', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  membershipId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  periodStart: date({ mode: 'string' }).notNull(),
  status: timesheetStatus().notNull().default('open'),
  submittedAt: ts(),
  reviewedBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  reviewedAt: ts(),
  reviewNote: text(),
}, (t) => [
  uniqueIndex('timesheets_member_week_uq').on(t.membershipId, t.periodStart),
  index('timesheets_org_status_idx').on(t.orgId, t.status),
  check('timesheets_no_self_review', sql`${t.reviewedBy} IS NULL OR ${t.reviewedBy} <> ${t.membershipId}`),
]);
