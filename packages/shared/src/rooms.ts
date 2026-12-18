import { z } from 'zod';
import { ROLES } from './roles';
import { ROOM_ACCESS, ROOM_KINDS } from './work-constants';

const isoTime = z.iso.datetime({ offset: true });

/** FR-8.1 create a room (Supervisors and above). */
export const createRoomSchema = z.object({
  name: z.string().trim().min(2, 'At least 2 characters').max(80),
  description: z.string().trim().max(500).nullable().optional(),
  kind: z.enum(ROOM_KINDS).default('team'),
  access: z.enum(ROOM_ACCESS).default('open'),
  minRole: z.enum(ROLES).nullable().optional(),
  teamId: z.uuid().nullable().optional(),
  maxParticipants: z.number().int().min(2).max(500).nullable().optional(),
});
export const updateRoomSchema = z.object({
  name: z.string().trim().min(2, 'At least 2 characters').max(80).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  kind: z.enum(ROOM_KINDS).optional(),
  access: z.enum(ROOM_ACCESS).optional(),
  minRole: z.enum(ROLES).nullable().optional(),
  teamId: z.uuid().nullable().optional(),
  maxParticipants: z.number().int().min(2).max(500).nullable().optional(),
});
export const roomMembersSchema = z.object({
  members: z.array(z.object({ membershipId: z.uuid(), role: z.enum(['host', 'member']) })).max(500),
});
export const lockRoomSchema = z.object({ locked: z.boolean() });
export const archiveRoomSchema = z.object({ archived: z.boolean() });
export const removeFromRoomSchema = z.object({ membershipId: z.uuid() });
export const answerKnockSchema = z.object({ admit: z.boolean() });
export const postMessageSchema = z.object({
  body: z.string().trim().min(1, 'Write something').max(4000, 'At most 4,000 characters'),
  parentId: z.uuid().optional(),
  isAnnouncement: z.boolean().optional(),
});
export const pinMessageSchema = z.object({ pinned: z.boolean() });
export const messagesQuerySchema = z.object({ before: isoTime.optional(), parentId: z.uuid().optional() });
export const rollCallQuerySchema = z.object({ from: isoTime, to: isoTime })
  .refine((v) => Date.parse(v.to) > Date.parse(v.from), { message: 'End must be after start', path: ['to'] })
  .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 24 * 3600_000, { message: 'At most 24 hours', path: ['to'] });

// ── Module 9: presence ──
/** FR-9.2: Do not disturb for a period, and a status message with an expiry. `null` clears. */
export const setStatusSchema = z.object({
  text: z.string().trim().max(100).nullable().optional(),
  textMinutes: z.number().int().min(1).max(7 * 24 * 60).nullable().optional(),
  dndMinutes: z.number().int().min(1).max(24 * 60).nullable().optional(),
});
