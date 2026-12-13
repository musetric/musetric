import { z } from 'zod';
import { delayRunSchema } from './runs.js';

const monitoringStatusSchema = z.object({
  status: z.string(),
  delayMs: z.number().optional(),
  reason: z.string().optional(),
  refusal: z
    .object({
      kind: z.string(),
      output: z.string().optional(),
      delayMs: z.number().optional(),
      mostMs: z.number().optional(),
      couplingDb: z.number().optional(),
      mostLevel: z.number().optional(),
      reason: z.string().optional(),
    })
    .optional(),
});

export type MonitoringStatus = z.infer<typeof monitoringStatusSchema>;

const heardLevelSchema = z.object({
  peak: z.number(),
  rms: z.number(),
  frames: z.number(),
});

export const monitorRunSchema = z.object({
  sampleRate: z.number(),
  level: z.number(),
  route: z.string().optional(),
  opened: monitoringStatusSchema,
  openMs: z.number(),
  stalledAtMs: z.number().optional(),
  ended: monitoringStatusSchema,
  underruns: z.number(),
  take: delayRunSchema.optional(),
  windows: z.array(
    z.object({
      atMs: z.number(),
      delayMs: z.number().optional(),
      muted: monitoringStatusSchema.shape.refusal,
      reopenings: z.number(),
      silences: z.number(),
      longestSilenceMs: z.number(),
      input: heardLevelSchema,
      mixed: heardLevelSchema,
      playedFrames: z.number(),
      gaps: z.number(),
      drops: z.number(),
      droppedFrames: z.number(),
      brokenFrames: z.number(),
      longCalls: z.number(),
    }),
  ),
});

export type MonitorRun = z.infer<typeof monitorRunSchema>;
