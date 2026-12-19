import { z } from 'zod';

export const insightsQuerySchema = z.object({ days: z.coerce.number().int().refine((d) => d === 7 || d === 30, 'Use 7 or 30').optional() });
export const reportQuerySchema = z.object({ teamId: z.uuid().optional(), weeks: z.coerce.number().int().min(4).max(26).optional() });
