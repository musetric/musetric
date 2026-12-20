import { z } from 'zod';

export const measuredSchema = z.object({
  output: z.string(),
  underruns: z.number(),
  allocations: z.number(),
  callbackTimes: z.array(z.tuple([z.number(), z.number()])),
  longestCallbackMicros: z.number().optional(),
  takeFramesSent: z.number(),
  inputLostFrames: z.number(),
  inputOverruns: z.number(),
  cleaningsStarted: z.number().optional(),
  cleaningsDone: z.number().optional(),
  freshSnapshot: z.boolean().optional(),
});

export type NativeMeasured = z.infer<typeof measuredSchema>;
