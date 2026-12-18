import { z } from 'zod';
import { BUG_CLOSE_REASONS, BUG_SEVERITIES, BUG_STATUSES } from './work-constants';

const text = (max: number) => z.string().trim().max(max).nullable().optional();

/** FR-6.1 raise a bug; the fixer defaults to the task's developer (FR-6.2). */
export const createBugSchema = z.object({
  taskId: z.uuid(),
  title: z.string().trim().min(3, 'Use at least 3 characters').max(200),
  steps: text(10000),
  description: text(10000),
  severity: z.enum(BUG_SEVERITIES).default('medium'),
  assignedTo: z.uuid().nullable().optional(),
});
export const updateBugSchema = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  steps: text(10000),
  description: text(10000),
  severity: z.enum(BUG_SEVERITIES).optional(),
  assignedTo: z.uuid().nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, 'Nothing to update');

/** FR-6.4: a close reason is required; duplicates point at the original. */
export const closeBugSchema = z.object({
  reason: z.enum(BUG_CLOSE_REASONS),
  duplicateOfNumber: z.number().int().positive().optional(),
  note: z.string().trim().max(1000).optional(),
}).refine((v) => v.reason !== 'duplicate' || v.duplicateOfNumber, { message: 'Enter the BTR number it duplicates', path: ['duplicateOfNumber'] });
export const reopenBugSchema = z.object({ reason: z.string().trim().min(3, 'Say what is still wrong').max(1000) });

/** FR-6.5 attribution: a Supervisor records whose work introduced it; the member may dispute. */
export const attributeBugSchema = z.object({
  responsibleId: z.uuid().nullable(),
  attribution: z.enum(['pending', 'confirmed', 'none']),
});
export const disputeBugSchema = z.object({ note: z.string().trim().min(3, 'Explain why').max(1000) });

export const bugFilterSchema = z.object({
  status: z.union([z.enum(BUG_STATUSES), z.literal('active')]).optional(),
  severity: z.enum(BUG_SEVERITIES).optional(),
  projectKey: z.string().trim().toUpperCase().max(10).optional(),
  assigneeId: z.uuid().optional(),
  taskId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
});
