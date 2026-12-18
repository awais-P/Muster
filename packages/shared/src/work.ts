import { z } from 'zod';
import { PRIORITIES, PROJECT_KEY_RE, TASK_STATUSES } from './work-constants';

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const createProjectSchema = z.object({
  name: z.string().trim().min(2, 'Use at least 2 characters').max(120),
  key: z.string().trim().toUpperCase().regex(PROJECT_KEY_RE, '2–10 capital letters or digits, starting with a letter'),
  description: optionalText(1000),
  teamId: z.uuid().nullable().optional(),
  pipelineId: z.uuid().optional(),
});
export const updateProjectSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: optionalText(1000),
  teamId: z.uuid().nullable().optional(),
  status: z.enum(['active', 'on_hold', 'archived']).optional(),
  stuckAfterDays: z.number().int().min(1).max(60).optional(),
}).refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const createSectionSchema = z.object({ name: z.string().trim().min(1, 'Enter a name').max(80) });
export const updateSectionSchema = z.object({ name: z.string().trim().min(1).max(80).optional(), position: z.number().int().min(1).max(32000).optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

const taskFields = {
  title: z.string().trim().min(3, 'Use at least 3 characters').max(200),
  description: optionalText(20000),
  externalRef: optionalText(40),
  sectionId: z.uuid().nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
  estimateMinutes: z.number().int().positive().max(100000).nullable().optional(),
};
export const createTaskSchema = z.object(taskFields);
/** `version` is required: a stale edit is refused instead of silently overwriting someone else's change. */
export const updateTaskSchema = z.object({ ...taskFields, title: taskFields.title.optional(), version: z.number().int().positive() });

/** `overrideReason` lets a manager knowingly break separation of duties (FR-4.6); it is logged. */
export const setAssigneesSchema = z.object({ assigneeIds: z.array(z.uuid()).max(10), overrideReason: z.string().trim().min(3).max(500).optional() });
export const commentSchema = z.object({ body: z.string().trim().min(1, 'Write something').max(5000) });

export const taskFilterSchema = z.object({
  q: z.string().trim().max(100).optional(),
  stageId: z.uuid().optional(),
  assigneeId: z.uuid().optional(),
  sectionId: z.uuid().optional(),
  priority: z.enum(PRIORITIES).optional(),
  status: z.enum(TASK_STATUSES).optional(),
});

// ── Module 4: pipeline engine ──
const reason = z.string().trim().min(3, 'Give a short reason').max(1000);
export const reasonSchema = z.object({ reason });
export const sendBackSchema = z.object({ reason, toStageId: z.uuid().optional() });
export const reopenSchema = z.object({ reason, toStageId: z.uuid().optional() });

export const createPipelineSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).nullable().optional(),
  copyFromId: z.uuid().optional(),
});
export const updatePipelineSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  isDefault: z.literal(true).optional(),
}).refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const stageInputSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(60),
  kind: z.enum(['work', 'review', 'qa', 'approval', 'done']),
  requiredPasses: z.number().int().min(1).max(10),
  /** Index (in this list) of the stage a task returns to; null = cannot send back. */
  sendBackToIndex: z.number().int().min(0).nullable(),
  defaultAssigneeId: z.uuid().nullable(),
  separateDuties: z.boolean(),
  blockOnOpenBugs: z.boolean(),
  skipWhenNoBugs: z.boolean(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
});
export type StageInput = z.infer<typeof stageInputSchema>;
export const saveStagesSchema = z.object({ stages: z.array(stageInputSchema).min(2).max(15) })
  .superRefine(({ stages }, ctx) => {
    const done = stages.filter((s) => s.kind === 'done').length;
    if (done !== 1 || stages[stages.length - 1]!.kind !== 'done') ctx.addIssue({ code: 'custom', message: 'Exactly one Done stage, and it must be last', path: ['stages'] });
    stages.forEach((s, i) => {
      if (s.sendBackToIndex !== null && (s.sendBackToIndex >= i || stages[s.sendBackToIndex]?.kind === 'done')) {
        ctx.addIssue({ code: 'custom', message: `“${s.name}” can only send back to an earlier stage`, path: ['stages', i, 'sendBackToIndex'] });
      }
    });
    const names = stages.map((s) => s.name.toLowerCase());
    if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', message: 'Stage names must be different', path: ['stages'] });
  });
