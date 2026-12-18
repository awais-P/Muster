import { z } from 'zod';

const isoTime = z.iso.datetime({ offset: true });
const day = z.iso.date();
const reason = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500);

export const breakSchema = z.object({ reason: z.string().trim().max(80).optional() });

/** FR-10.8 report for a date range (at most ~3 months), for one member or a team; defaults to yourself. */
export const attendanceReportSchema = z.object({ from: day, to: day, memberId: z.uuid().optional(), teamId: z.uuid().optional() })
  .refine((v) => v.to >= v.from, { message: 'End must be on or after start', path: ['to'] })
  .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 92 * 86_400_000, { message: 'At most 3 months at a time', path: ['to'] });

export const holidaySchema = z.object({ date: day, name: z.string().trim().min(2, 'Give it a name').max(80) });
export const holidaysQuerySchema = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });

/** FR-10.7: fix a missed clock-in or clock-out; applied after a Supervisor approves. */
export const attendanceCorrectionSchema = z.object({ date: day, clockIn: isoTime, clockOut: isoTime, reason })
  .refine((v) => Date.parse(v.clockOut) > Date.parse(v.clockIn), { message: 'Clock-out must be after clock-in', path: ['clockOut'] })
  .refine((v) => Date.parse(v.clockOut) - Date.parse(v.clockIn) <= 16 * 3600_000, { message: 'At most 16 hours', path: ['clockOut'] });
