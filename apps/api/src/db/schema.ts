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

/** Feature switches and score weights (FR-14.1). Read with defaults: DEFAULT_SCORE_WEIGHTS, DEFAULT_RETENTION_MONTHS. */
export type OrgSettings = { checklistDismissed?: boolean; scoreWeights?: Partial<Record<'output' | 'firstPassYield' | 'bugRate' | 'timeliness' | 'punctuality' | 'estimateAccuracy', number>>; retentionMonths?: number };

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
  /** First day attendance is counted (FR-10.2): earlier days are never absences. */
  attendanceSince: date({ mode: 'string' }).notNull().default(sql`CURRENT_DATE`),
  /** Next BTR number; taken atomically with UPDATE … RETURNING (FR-6.1). */
  nextBugNumber: integer().notNull().default(1),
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

// ── Audit trail (spec §3.9.5 activity_log). Append-only: a trigger (migration 0014) refuses UPDATE and DELETE. ──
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
  /** FR-7.3: a task is "stuck" after this many working days in one stage. */
  stuckAfterDays: smallint().notNull().default(3),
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
  /** When the task entered its current stage; set by the engine on every stage change. */
  stageEnteredAt: ts().notNull().defaultNow(),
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

// ── Module 6: bug reports (BTR) ──
export const bugSeverity = pgEnum('bug_severity', ['low', 'medium', 'high', 'critical']);
export const bugStatus = pgEnum('bug_status', ['open', 'in_progress', 'fixed', 'verified', 'reopened', 'closed']);
export const bugCloseReason = pgEnum('bug_close_reason', ['fixed', 'cannot_reproduce', 'wont_fix', 'duplicate']);
export const bugAttribution = pgEnum('bug_attribution', ['pending', 'confirmed', 'disputed', 'none']);

/** A bug raised against a task, usually during QA. Open = open | in_progress | fixed | reopened (verified and closed are resolved). */
export const bugReports = pgTable('bug_reports', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  taskId: uuid().notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  number: integer().notNull(),
  title: varchar({ length: 200 }).notNull(),
  description: text(),
  steps: text(),
  severity: bugSeverity().notNull().default('medium'),
  status: bugStatus().notNull().default('open'),
  closeReason: bugCloseReason(),
  duplicateOfId: uuid().references((): AnyPgColumn => bugReports.id, { onDelete: 'set null' }),
  foundInStageId: uuid().references(() => pipelineStages.id, { onDelete: 'set null' }),
  raisedBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  assignedTo: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  responsibleId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  attribution: bugAttribution().notNull().default('pending'),
  /** The responsible member's side when they dispute the attribution. */
  attributionNote: text(),
  reopenCount: smallint().notNull().default(0),
  createdAt: createdAt(),
  updatedAt: createdAt(),
  resolvedAt: ts(),
  verifiedAt: ts(),
  closedAt: ts(),
}, (t) => [
  uniqueIndex('bug_reports_org_number_uq').on(t.orgId, t.number),
  index('bug_reports_task_status_idx').on(t.taskId, t.status),
  index('bug_reports_org_status_idx').on(t.orgId, t.status),
  index('bug_reports_assigned_idx').on(t.assignedTo, t.status),
  check('bug_reports_close_reason', sql`(${t.status} = 'closed') = (${t.closeReason} IS NOT NULL)`),
  check('bug_reports_duplicate', sql`${t.closeReason} IS DISTINCT FROM 'duplicate' OR ${t.duplicateOfId} IS NOT NULL`),
]);

// ── Module 8: rooms ──
export const roomKind = pgEnum('room_kind', ['team', 'project', 'meeting', 'social']);
export const roomAccess = pgEnum('room_access', ['open', 'restricted', 'private']);
export const roomRole = pgEnum('room_role', ['host', 'member']);
export const leaveReason = pgEnum('leave_reason', ['left', 'disconnected', 'removed', 'room_locked', 'day_end']);

/** A space on the rooms dashboard ("ERP Team", "Daily Stand-up", "Lounge"). Archived rooms are read-only (FR-8.9). */
export const rooms = pgTable('rooms', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  teamId: uuid().references(() => teams.id, { onDelete: 'set null' }),
  name: varchar({ length: 80 }).notNull(),
  description: text(),
  kind: roomKind().notNull().default('team'),
  access: roomAccess().notNull().default('open'),
  /** Restricted rooms: lowest role that may join without being listed. */
  minRole: memberRole(),
  isLocked: boolean().notNull().default(false),
  maxParticipants: smallint(),
  isArchived: boolean().notNull().default(false),
  createdBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('rooms_org_name_uq').on(t.orgId, sql`lower(${t.name})`), index('rooms_org_idx').on(t.orgId, t.isArchived)]);

/** Allow-list and hosts of a room. */
export const roomMembers = pgTable('room_members', {
  roomId: uuid().notNull().references(() => rooms.id, { onDelete: 'cascade' }),
  membershipId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  role: roomRole().notNull().default('member'),
  addedBy: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  addedAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.roomId, t.membershipId] }), index('room_members_member_idx').on(t.membershipId)]);

/** Roll-call log (FR-10.4): one row per visit; a rejoin is a new row. One open visit per person (DB rule). */
export const roomAttendance = pgTable('room_attendance', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  roomId: uuid().notNull().references(() => rooms.id, { onDelete: 'cascade' }),
  membershipId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  joinedAt: ts().notNull().defaultNow(),
  leftAt: ts(),
  leaveReason: leaveReason(),
  durationSeconds: integer().generatedAlwaysAs(sql`(extract(epoch from (left_at - joined_at)))::integer`),
  client: varchar({ length: 20 }),
}, (t) => [
  uniqueIndex('room_attendance_one_open_uq').on(t.membershipId).where(sql`${t.leftAt} IS NULL`),
  index('room_attendance_room_idx').on(t.roomId, t.joinedAt),
  index('room_attendance_member_idx').on(t.membershipId, t.joinedAt),
  // FR-14.5 retention purge walks each organization's oldest visits.
  index('room_attendance_org_idx').on(t.orgId, t.joinedAt),
  check('room_attendance_order', sql`${t.leftAt} IS NULL OR ${t.leftAt} >= ${t.joinedAt}`),
]);

/** Room chat with threads (parentId) and pinned announcements (FR-8.8). */
export const roomMessages = pgTable('room_messages', {
  id: id(),
  roomId: uuid().notNull().references(() => rooms.id, { onDelete: 'cascade' }),
  authorId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  parentId: uuid().references((): AnyPgColumn => roomMessages.id, { onDelete: 'cascade' }),
  body: text().notNull(),
  isAnnouncement: boolean().notNull().default(false),
  createdAt: createdAt(),
  editedAt: ts(),
  deletedAt: ts(),
}, (t) => [
  index('room_messages_room_idx').on(t.roomId, t.createdAt),
  index('room_messages_parent_idx').on(t.parentId),
  check('room_messages_body_len', sql`char_length(${t.body}) BETWEEN 1 AND 4000`),
]);

// ── Module 10: workday roll call ──
export const clockOutReason = pgEnum('clock_out_reason', ['manual', 'auto_day_end', 'supervisor']);

/** One workday per person per date (organization time zone); one open workday at a time (DB rules). */
export const workSessions = pgTable('work_sessions', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  membershipId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  workDate: date({ mode: 'string' }).notNull(),
  clockInAt: ts().notNull().defaultNow(),
  clockOutAt: ts(),
  clockOutReason: clockOutReason(),
  lateMinutes: smallint().notNull().default(0),
  earlyLeaveMinutes: smallint().notNull().default(0),
  /** Set when the day-end job closed the workday (FR-10.3). */
  needsReview: boolean().notNull().default(false),
}, (t) => [
  uniqueIndex('work_sessions_one_open_uq').on(t.membershipId).where(sql`${t.clockOutAt} IS NULL`),
  uniqueIndex('work_sessions_member_date_uq').on(t.membershipId, t.workDate),
  index('work_sessions_org_date_idx').on(t.orgId, t.workDate),
  check('work_sessions_order', sql`${t.clockOutAt} IS NULL OR ${t.clockOutAt} >= ${t.clockInAt}`),
]);

/** Breaks pause attendance time. */
export const workBreaks = pgTable('work_breaks', {
  id: id(),
  workSessionId: uuid().notNull().references(() => workSessions.id, { onDelete: 'cascade' }),
  startedAt: ts().notNull().defaultNow(),
  endedAt: ts(),
  reason: varchar({ length: 80 }),
}, (t) => [
  uniqueIndex('work_breaks_one_open_uq').on(t.workSessionId).where(sql`${t.endedAt} IS NULL`),
  check('work_breaks_order', sql`${t.endedAt} IS NULL OR ${t.endedAt} >= ${t.startedAt}`),
]);

/** Organization holidays: never counted as absences (FR-10.9). */
export const holidays = pgTable('holidays', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  holidayDate: date({ mode: 'string' }).notNull(),
  name: varchar({ length: 80 }).notNull(),
}, (t) => [uniqueIndex('holidays_org_date_uq').on(t.orgId, t.holidayDate)]);

// ── Module 12: notifications ──
/** FR-12.2 inbox. `deliver_at` is later than `created_at` when it was held for Do not disturb (FR-12.5). */
export const notifications = pgTable('notifications', {
  id: id(),
  orgId: uuid().notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  recipientId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  type: varchar({ length: 40 }).notNull(),
  entityType: varchar({ length: 20 }).notNull(),
  entityId: uuid().notNull(),
  actorId: uuid().references(() => memberships.id, { onDelete: 'set null' }),
  payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  readAt: ts(),
  deliverAt: ts().notNull().defaultNow(),
  createdAt: createdAt(),
}, (t) => [
  index('notifications_inbox_idx').on(t.recipientId, t.deliverAt),
  index('notifications_unread_idx').on(t.recipientId).where(sql`${t.readAt} IS NULL`),
  index('notifications_created_idx').on(t.createdAt),
]);

/** FR-12.4 per-type channel choices; no row = defaults (in-app on, email off). */
export const notificationPrefs = pgTable('notification_prefs', {
  membershipId: uuid().notNull().references(() => memberships.id, { onDelete: 'cascade' }),
  type: varchar({ length: 40 }).notNull(),
  inApp: boolean().notNull().default(true),
  email: boolean().notNull().default(false),
  push: boolean().notNull().default(false),
}, (t) => [primaryKey({ columns: [t.membershipId, t.type] })]);
