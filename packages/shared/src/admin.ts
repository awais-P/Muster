// Module 14 — administration: settings (FR-14.1), audit search (FR-14.2), spreadsheet import (FR-14.3), export (FR-14.4).
import { z } from 'zod';
import { SCORE_DIMENSIONS } from './work-constants';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const weight = z.number().int('Whole numbers only').min(0, '0–100').max(100, '0–100');

/** FR-14.1: every field is optional; only what is sent changes. Work hours are checked against the stored values too. */
export const orgSettingsSchema = z.object({
  name: z.string().trim().min(2, 'Enter the organization name').max(120),
  timezone: z.string().min(1).max(64)
    .refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone'),
  workDays: z.array(z.number().int().min(1).max(7)).min(1, 'Pick at least one working day').max(7)
    .transform((d) => [...new Set(d)].sort((a, b) => a - b)),
  workStart: hhmm,
  workEnd: hhmm,
  lateAfterMinutes: z.number().int().min(0, '0–240 minutes').max(240, '0–240 minutes'),
  checkinIntervalMinutes: z.number().int().min(15, '15–480 minutes').max(480, '15–480 minutes'),
  disconnectAutopause: z.boolean(),
  maxTimerHours: z.number().int().min(1, '1–24 hours').max(24, '1–24 hours'),
  allowManualTime: z.boolean(),
  scoreWeights: z.object({
    output: weight, firstPassYield: weight, bugRate: weight, timeliness: weight, punctuality: weight, estimateAccuracy: weight,
  }).refine((w) => SCORE_DIMENSIONS.reduce((s, d) => s + w[d], 0) === 100, 'Weights must add up to 100'),
  retentionMonths: z.number().int().min(3, '3–60 months').max(60, '3–60 months'),
}).partial()
  .refine((v) => !(v.workStart && v.workEnd) || v.workEnd > v.workStart, { message: 'End time must be after start time', path: ['workEnd'] });
export type OrgSettingsInput = z.input<typeof orgSettingsSchema>;
export type OrgSettingsPatch = z.output<typeof orgSettingsSchema>;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
/** FR-14.2: newest first, keyset by id (`before`). Dates are in the organization's time zone. */
export const auditQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  action: z.string().trim().max(60).optional(),
  actorId: z.uuid().optional(),
  entityType: z.string().trim().max(20).optional(),
  from: day.optional(),
  to: day.optional(),
  before: z.coerce.number().int().positive().optional(),
});

/** FR-14.3: one spreadsheet row after column mapping. Values are raw cell text; the server matches them. */
export const importRowSchema = z.object({
  line: z.number().int().min(1),
  title: z.string().max(1000).default(''),
  externalRef: z.string().max(1000).optional(),
  section: z.string().max(1000).optional(),
  priority: z.string().max(200).optional(),
  dueAt: z.string().max(200).optional(),
  estimateHours: z.string().max(200).optional(),
  description: z.string().max(20000).optional(),
  /** "Current stage" cell, matched to a stage name. */
  stage: z.string().max(200).optional(),
  /** "Final status" cell: done / open / cancelled ("Fully Completed" → done). */
  status: z.string().max(200).optional(),
  /** stage id → names cell ("Ali, Sara"). */
  assignees: z.record(z.uuid(), z.string().max(1000)).optional(),
  /** stage id → status cells for that stage (Dev. STATUS, Tester 1, Tester 2 …). */
  stageStatus: z.record(z.uuid(), z.array(z.string().max(200)).max(6)).optional(),
});
export type ImportRow = z.input<typeof importRowSchema>;

export const IMPORT_MAX_ROWS = 2000;
export const IMPORT_STATUSES = ['open', 'done', 'cancelled'] as const;

export const importSchema = z.object({
  rows: z.array(importRowSchema).min(1, 'Nothing to import').max(IMPORT_MAX_ROWS, `At most ${IMPORT_MAX_ROWS} rows per import`),
  /** Unmatched person name (lower-cased) → member id, or "skip". */
  nameMap: z.record(z.string().max(200), z.union([z.uuid(), z.literal('skip')])).default({}),
  /** Unmatched "current stage" value (lower-cased) → stage id. */
  stageMap: z.record(z.string().max(200), z.uuid()).default({}),
  /** Unmatched "final status" value (lower-cased) → status. */
  statusMap: z.record(z.string().max(200), z.enum(IMPORT_STATUSES)).default({}),
  dryRun: z.boolean(),
});
export type ImportInput = z.input<typeof importSchema>;
export type ImportRequest = z.output<typeof importSchema>;

export const EXPORT_TABLES = [
  'organization', 'members', 'teams', 'team_members', 'pipelines', 'pipeline_stages', 'projects', 'sections', 'tasks', 'task_assignments',
  'task_transitions', 'task_comments', 'bug_reports', 'time_entries', 'time_requests', 'timesheets', 'work_sessions', 'work_breaks',
  'holidays', 'rooms', 'room_members', 'room_attendance', 'activity_log',
] as const;
export type ExportTable = (typeof EXPORT_TABLES)[number];
export const exportQuerySchema = z.object({ format: z.enum(['json', 'csv']).default('json'), table: z.enum(EXPORT_TABLES).optional() })
  .refine((v) => v.format === 'json' || !!v.table, { message: 'Pick a table for CSV', path: ['table'] });

export const eraseMemberSchema = z.object({ confirmName: z.string().trim().min(1).max(200) });
