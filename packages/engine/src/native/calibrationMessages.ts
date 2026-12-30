import { z } from 'zod';
import {
  recordingLatencyCalibrationClickVerdicts,
  recordingLatencyCalibrationOutcomeKinds,
} from '../calibration/protocol.cross.js';

const verdictSchema = z.enum(recordingLatencyCalibrationClickVerdicts);

const clickSchema = z.object({
  clickIndex: z.number(),
  peak: z.object({
    clickFrame: z.number(),
    onsetFrame: z.number(),
    peakValue: z.number(),
    noiseValue: z.number(),
    tone: z.number(),
  }),
  verdict: verdictSchema,
});

const outcomeSchema = z.union([
  z.object({
    kind: z.literal('measured'),
    latencyFrameCount: z.number(),
    measuredLatencyFrameCounts: z.array(z.number()),
  }),
  z.object({
    kind: z.enum(recordingLatencyCalibrationOutcomeKinds).exclude(['measured']),
  }),
]);

export const calibrationSchema = z.object({
  type: z.literal('calibration'),
  notice: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('level'),
      clickIndex: z.number(),
      level: z.number(),
      quiet: z.number().optional(),
    }),
    clickSchema.extend({ kind: z.literal('heard') }),
    clickSchema.extend({ kind: z.literal('closed') }),
    z.object({
      kind: z.literal('done'),
      verdicts: z.array(verdictSchema),
      outcome: outcomeSchema,
      guessFrameCount: z.number().optional(),
      roundTripFrameCount: z.number().optional(),
    }),
    z.object({ kind: z.literal('roundBegan') }),
    z.object({ kind: z.literal('roundOver') }),
    z.object({ kind: z.literal('failed'), reason: z.string() }),
  ]),
});

export const calibrationPlanSchema = z.object({
  clickCount: z.number(),
  seconds: z.number(),
});
