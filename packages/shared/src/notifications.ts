import { z } from 'zod';
import { NOTIFICATION_TYPES } from './work-constants';

export const notificationsQuerySchema = z.object({ before: z.iso.datetime({ offset: true }).optional() });
export const markReadSchema = z.object({ ids: z.array(z.uuid()).max(200).optional(), all: z.boolean().optional() })
  .refine((v) => v.all || (v.ids && v.ids.length > 0), { message: 'Give ids or all' });
export const notificationPrefSchema = z.object({ type: z.enum(NOTIFICATION_TYPES), inApp: z.boolean(), email: z.boolean() });
