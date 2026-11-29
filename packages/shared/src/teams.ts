import { z } from 'zod';
import { ROLES } from './roles';

const name = z.string().trim().min(2, 'Use at least 2 characters').max(80);
const description = z.string().trim().max(500).nullable();

export const createTeamSchema = z.object({ name, description: description.optional(), leadId: z.uuid().nullable().optional() });
export const updateTeamSchema = z.object({ name: name.optional(), description: description.optional(), leadId: z.uuid().nullable().optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export const teamMemberSchema = z.object({ membershipId: z.uuid() });

/** FR-2.2 / FR-2.4: role, manager and title. Owner is never granted here (ownership is transferred). */
export const updateMemberSchema = z.object({
  role: z.enum(ROLES).exclude(['owner']).optional(),
  reportsToId: z.uuid().nullable().optional(),
  jobTitle: z.string().trim().max(80).nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const transferOwnershipSchema = z.object({ membershipId: z.uuid() });
