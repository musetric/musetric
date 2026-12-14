import { z } from 'zod';

const pressSchema = z.discriminatedUnion('press', [
  z.strictObject({
    press: z.enum(['play', 'stop', 'record', 'stopRecording']),
    afterMs: z.number(),
  }),
  z.strictObject({
    press: z.enum(['hold', 'release']),
    afterMs: z.number(),
  }),
  z.strictObject({
    press: z.literal('seek'),
    afterMs: z.number(),
    toSeconds: z.number(),
  }),
  z.strictObject({
    press: z.literal('busy'),
    afterMs: z.number(),
    seconds: z.number(),
  }),
]);

export type Press = z.infer<typeof pressSchema>;

export const pressesSchema = z.strictObject({
  startSeconds: z.number(),
  restSeconds: z.number(),
  loopSeconds: z.number().optional(),
  presses: z.array(pressSchema),
});

export type Presses = z.infer<typeof pressesSchema>;

export const pressesRunSchema = z.object({
  sampleRate: z.number(),
  frameCount: z.number(),
  loop: z.object({ fromFrame: z.number(), toFrame: z.number() }).optional(),
  pressed: z.array(
    z.object({
      at: z.number(),
      press: z.string(),
      frameIndex: z.number(),
      toFrame: z.number().optional(),
    }),
  ),
  frames: z.array(
    z.object({
      at: z.number(),
      frameIndex: z.number(),
      playing: z.boolean(),
      recording: z.boolean(),
    }),
  ),
  refused: z.array(z.string()),
  ended: z.object({
    playing: z.boolean(),
    recording: z.boolean(),
    player: z.string(),
    refusal: z.string().optional(),
  }),
  pieces: z.array(
    z.object({
      songStartFrame: z.number(),
      frameCount: z.number(),
      tempo: z.number(),
    }),
  ),
});

export type PressesRun = z.infer<typeof pressesRunSchema>;
