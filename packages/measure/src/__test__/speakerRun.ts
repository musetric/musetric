import { z } from 'zod';
import { protocolSchema } from './runs.js';

export const speakerRunSchema = z.object({
  plug: z.boolean(),
  calibrationSkipped: z.boolean(),
  takes: z.array(
    z.object({
      output: z.string(),
      endedBy: z.enum(['stop', 'output', 'refused']),
      seconds: z.number(),
      notice: z.string(),
    }),
  ),
  pieces: z.array(
    z.object({
      songStartFrame: z.number(),
      frameCount: z.number(),
      songReachesMicrophone: z.boolean(),
    }),
  ),
  sampleRate: z.number(),
  failed: z.string().optional(),
  protocol: protocolSchema,
});

export type SpeakerRun = z.infer<typeof speakerRunSchema>;
