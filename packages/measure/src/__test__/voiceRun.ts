import { z } from 'zod';
import { protocolSchema } from './runs.js';

const voiceRowSchema = z.object({
  texts: z.array(z.string()),
  button: z.string(),
  enabled: z.boolean(),
});

export const voiceRunSchema = z.object({
  keep: z.boolean(),
  before: voiceRowSchema,
  steps: z.array(
    z.object({
      atMs: z.number(),
      kind: z.enum(['quiet', 'singing', 'measuring', 'answer']),
      texts: z.array(z.string()),
    }),
  ),
  offered: z.array(z.string()),
  closedWith: z.string().optional(),
  after: voiceRowSchema.optional(),
  failed: z.string().optional(),
  protocol: protocolSchema,
});

export type VoiceRun = z.infer<typeof voiceRunSchema>;
