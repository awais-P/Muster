import { z } from 'zod';

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/;
export const RESERVED_SLUGS = ['api', 'app', 'admin', 'login', 'signup', 'settings', 'account', 'invite', 'dev', 'onboarding', 'o', 'www', 'help', 'static', 'assets'];

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(SLUG_RE, '3–60 characters: lowercase letters, numbers and hyphens; cannot start or end with a hyphen')
  .refine((s) => !RESERVED_SLUGS.includes(s), 'This name is reserved');

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

export const createOrgSchema = z
  .object({
    name: z.string().trim().min(2, 'Enter the organization name').max(120),
    slug: slugSchema,
    timezone: z.string().min(1).max(64).default('Asia/Karachi')
      .refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone'),
    workDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).default([1, 2, 3, 4, 5]),
    workStart: timeSchema.default('09:00'),
    workEnd: timeSchema.default('18:00'),
  })
  .refine((v) => v.workEnd > v.workStart, { message: 'End time must be after start time', path: ['workEnd'] });

export type CreateOrgInput = z.input<typeof createOrgSchema>;

export { slugify } from './slugify';
