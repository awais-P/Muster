// Zod-free constants for projects and tasks (safe for the browser bundle).
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };

export const TASK_STATUSES = ['open', 'in_progress', 'blocked', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { open: 'Open', in_progress: 'In progress', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled' };

export const STAGE_KINDS = ['work', 'review', 'qa', 'approval', 'done'] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export const ASSIGNMENT_STATUSES = ['pending', 'in_progress', 'passed', 'sent_back', 'skipped'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

/** Project keys: 2–10 characters, uppercase letters and digits, starting with a letter (ERP, QA2). */
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;

/** "ERP Software" → "ERPS"; used to suggest a key from the project name. */
export function suggestProjectKey(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/).filter(Boolean);
  const key = words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] ?? '').slice(0, 4);
  return /^[A-Z]/.test(key) ? key.slice(0, 10) : `P${key}`.slice(0, 10);
}

// ── Module 6: bug reports ──
export const BUG_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type BugSeverity = (typeof BUG_SEVERITIES)[number];
export const BUG_STATUSES = ['open', 'in_progress', 'fixed', 'verified', 'reopened', 'closed'] as const;
export type BugStatus = (typeof BUG_STATUSES)[number];
export const BUG_STATUS_LABEL: Record<BugStatus, string> = { open: 'Open', in_progress: 'In progress', fixed: 'Fixed', verified: 'Verified', reopened: 'Reopened', closed: 'Closed' };
export const BUG_CLOSE_REASONS = ['fixed', 'cannot_reproduce', 'wont_fix', 'duplicate'] as const;
export type BugCloseReason = (typeof BUG_CLOSE_REASONS)[number];
export const BUG_CLOSE_REASON_LABEL: Record<BugCloseReason, string> = { fixed: 'Fixed', cannot_reproduce: 'Cannot reproduce', wont_fix: 'Won’t fix', duplicate: 'Duplicate' };
export const BUG_ATTRIBUTIONS = ['pending', 'confirmed', 'disputed', 'none'] as const;
export const bugKey = (n: number) => `BTR-${n}`;

// ── Module 8: rooms ──
export const ROOM_KINDS = ['team', 'project', 'meeting', 'social'] as const;
export type RoomKind = (typeof ROOM_KINDS)[number];
export const ROOM_KIND_LABEL: Record<RoomKind, string> = { team: 'Team', project: 'Project', meeting: 'Meeting', social: 'Social' };
export const ROOM_ACCESS = ['open', 'restricted', 'private'] as const;
export type RoomAccess = (typeof ROOM_ACCESS)[number];
export const ROOM_ACCESS_LABEL: Record<RoomAccess, string> = { open: 'Open', restricted: 'Restricted', private: 'Private' };
export const LEAVE_REASON_LABEL = { left: 'Left', disconnected: 'Disconnected', removed: 'Removed', room_locked: 'Room locked', day_end: 'Day end' } as const;
/** FR-8.4: a knock expires after 2 minutes. */
export const KNOCK_TTL_MS = 2 * 60_000;

// ── Module 9: presence ──
/** FR-9.1 precedence: In meeting > Working > In room > Available > Away > Offline. "dnd" is the manual Do-not-disturb. */
export const PRESENCE_STATES = ['in_meeting', 'working', 'in_room', 'available', 'dnd', 'away', 'offline'] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];
export const PRESENCE_LABEL: Record<PresenceState, string> = {
  in_meeting: 'In a meeting', working: 'Working', in_room: 'In a room', available: 'Available', dnd: 'Do not disturb', away: 'Away', offline: 'Offline',
};
/** FR-9.1: away after 10 minutes without activity or with the app in the background. */
export const AWAY_AFTER_MS = 10 * 60_000;

// ── Module 10: attendance ──
export const DAY_STATUSES = ['present', 'late', 'absent', 'holiday', 'off', 'pending', 'future', 'not_joined'] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];
export const DAY_STATUS_LABEL: Record<DayStatus, string> = {
  present: 'Present', late: 'Late', absent: 'Absent', holiday: 'Holiday', off: 'Day off', pending: 'Not in yet', future: '—', not_joined: '—',
};
/** FR-10.3: an open workday is closed this many hours after work_end. */
export const DAY_END_AFTER_HOURS = 4;

// ── Module 12: notifications ──
export const NOTIFICATION_TYPES = [
  'task_assigned', 'task_sent_back', 'mention', 'bug_assigned', 'bug_fixed', 'bug_verified', 'bug_reopened',
  'time_request_new', 'time_request_reviewed', 'timesheet_submitted', 'timesheet_reviewed', 'role_changed',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
export const NOTIFICATION_LABEL: Record<NotificationType, string> = {
  task_assigned: 'A task is ready for you', task_sent_back: 'A task is sent back to you', mention: 'Someone mentions you',
  bug_assigned: 'A bug is assigned to you', bug_fixed: 'A bug you raised is fixed', bug_verified: 'Your fix is verified', bug_reopened: 'Your fix is reopened',
  time_request_new: 'Time requests to review', time_request_reviewed: 'Your time requests are decided',
  timesheet_submitted: 'Weeks submitted for review', timesheet_reviewed: 'Your week is approved or rejected', role_changed: 'Your role changes',
};
/** FR-12.4: these can never be switched off in-app. */
export const NOTIFICATION_LOCKED: readonly NotificationType[] = ['task_assigned', 'task_sent_back'];

// ── Module 13: scorecards (scope §3.8) ──
export const SCORE_DIMENSIONS = ['output', 'firstPassYield', 'bugRate', 'timeliness', 'punctuality', 'estimateAccuracy'] as const;
export type ScoreDimension = (typeof SCORE_DIMENSIONS)[number];
export type ScoreWeights = Record<ScoreDimension, number>;
/** Percent weights; estimate accuracy is shown only by default. */
export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = { output: 30, firstPassYield: 25, bugRate: 15, timeliness: 20, punctuality: 10, estimateAccuracy: 0 };
export const SCORE_LABEL: Record<ScoreDimension, string> = {
  output: 'Output', firstPassYield: 'First-pass yield', bugRate: 'Bug rate', timeliness: 'On time', punctuality: 'Punctuality', estimateAccuracy: 'Estimate accuracy',
};
/** BR-16: no score with fewer passed stages than this in the window. */
export const MIN_PASSED_FOR_SCORE = 5;
/** FR-14.5 default retention for presence and attendance logs. */
export const DEFAULT_RETENTION_MONTHS = 12;
