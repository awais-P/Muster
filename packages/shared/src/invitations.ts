import { z } from 'zod';
import { ROLES } from './roles';
import { emailSchema } from './auth';

export const createInvitationSchema = z.object({
  kind: z.enum(['email', 'link']),
  email: emailSchema.optional(),
  role: z.enum(ROLES).exclude(['owner']),
}).refine((v) => v.kind === 'link' || !!v.email, { message: 'Enter an email address', path: ['email'] });

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

export { INVITE_TTL_DAYS } from './constants';
