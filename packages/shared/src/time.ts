import { z } from 'zod';

const isoTime = z.iso.datetime({ offset: true });
const reason = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500);
/** A Monday, YYYY-MM-DD (weeks start on Monday in the organization's time zone). */
const weekDate = z.iso.date();

export const startTimerSchema = z.object({ assignmentId: z.uuid() });

/** FR-5.8 forgotten time: applied only after a supervisor approves. */
export const createTimeRequestSchema = z.object({
  taskId: z.uuid(),
  start: isoTime,
  end: isoTime,
  reason,
}).refine((v) => Date.parse(v.end) > Date.parse(v.start), { message: 'End must be after start', path: ['end'] });

export const decideSchema = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() })
  .refine((v) => v.approve || (v.note && v.note.length >= 3), { message: 'Say why you are rejecting it', path: ['note'] });

/** FR-5.9 supervisor correction of a finished entry; always with a reason (audited). */
export const editEntrySchema = z.object({ startedAt: isoTime.optional(), endedAt: isoTime.optional(), reason })
  .refine((v) => v.startedAt || v.endedAt, 'Nothing to change');
export const deleteEntrySchema = z.object({ reason });

export const entriesQuerySchema = z.object({ from: isoTime, to: isoTime, memberId: z.uuid().optional() });
export const weekQuerySchema = z.object({ week: weekDate.optional(), memberId: z.uuid().optional() });
export const submitWeekSchema = z.object({ week: weekDate });
export const decideWeekSchema = z.object({ memberId: z.uuid(), week: weekDate, approve: z.boolean(), note: z.string().trim().max(500).optional() })
  .refine((v) => v.approve || (v.note && v.note.length >= 3), { message: 'Say why you are rejecting it', path: ['note'] });
export const reopenWeekSchema = z.object({ memberId: z.uuid(), week: weekDate, reason });
