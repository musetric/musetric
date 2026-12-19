import { z } from 'zod';
import { protocolSchema } from './runs.js';

const callbackTimesSchema = z.array(z.tuple([z.number(), z.number()]));

export const cleaningReadingSchema = z.object({
  ms: z.number(),
  underruns: z.number(),
  inputLostFrames: z.number(),
  inputOverruns: z.number(),
  longestCallbackMicros: z.number(),
  cleaningsStarted: z.number(),
  cleaningsDone: z.number(),
});

export const cleaningWindowSchema = z.object({
  kind: z.enum(['take', 'takeWhileCleaning', 'playWhileCleaning']),
  endedBy: z.enum(['stop', 'cleaned', 'songEnd', 'timeout']),
  notice: z.string(),
  readings: z.array(cleaningReadingSchema),
  callbackTimesFirst: callbackTimesSchema,
  callbackTimesLast: callbackTimesSchema,
});

export const cleaningRunSchema = z.object({
  calibrationSkipped: z.boolean(),
  seconds: z.number(),
  sampleRate: z.number(),
  windows: z.array(cleaningWindowSchema),
  failed: z.string().optional(),
  protocol: protocolSchema,
});

export type CleaningReading = z.infer<typeof cleaningReadingSchema>;
export type CleaningWindow = z.infer<typeof cleaningWindowSchema>;
export type CleaningRun = z.infer<typeof cleaningRunSchema>;
