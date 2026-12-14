import { z } from 'zod';
import {
  inputKeySchema,
  inputModifierSchema,
  pointerKindSchema,
} from './measureInput.js';

const ratioSchema = z.strictObject({ x: z.number(), y: z.number() });

const placeSchema = z.enum([
  'picture',
  'line',
  'control',
  'bar',
  'tracks',
  'word',
  'wordOutsideLoop',
  'wordsOfLine',
  'loopEnd',
]);

export type GesturePlace = z.infer<typeof placeSchema>;

const actionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('drag'),
    pointer: pointerKindSchema,
    modifier: inputModifierSchema.optional(),
    from: ratioSchema,
    to: ratioSchema,
    stillMs: z.number(),
    durationMs: z.number(),
    stayMs: z.number(),
  }),
  z.strictObject({
    kind: z.literal('pinch'),
    along: z.enum(['time', 'pitch']),
    from: z.number(),
    to: z.number(),
  }),
  z.strictObject({
    kind: z.literal('wheel'),
    modifier: inputModifierSchema.optional(),
    deltaY: z.number(),
    turns: z.int(),
  }),
  z.strictObject({
    kind: z.literal('key'),
    key: inputKeySchema,
    repeats: z.int(),
  }),
]);

export type GestureAction = z.infer<typeof actionSchema>;

export const gestureSchema = z.strictObject({
  place: placeSchema,
  inLoop: z.boolean(),
  action: actionSchema,
});

export type Gesture = z.infer<typeof gestureSchema>;

const spanSchema = z.object({ fromFrame: z.number(), toFrame: z.number() });

export type GestureSpan = z.infer<typeof spanSchema>;

const viewSchema = z.object({
  lineX: z.number().optional(),
  minFrequency: z.number(),
  maxFrequency: z.number(),
  range: spanSchema.optional(),
});

export type GestureView = z.infer<typeof viewSchema>;

export const gestureFrameSchema = z.tuple([
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number().nullable(),
  z.number().nullable(),
]);

export type GestureFrame = [
  epochMs: number,
  frameIndex: number,
  playing: number,
  held: number,
  barRatio: number | null,
  tracksRatio: number | null,
];

export const gestureRunSchema = z.object({
  sampleRate: z.number(),
  frameCount: z.number(),
  place: z.object({ width: z.number(), height: z.number() }),
  pictureWidth: z.number(),
  tracksWidth: z.number().optional(),
  words: spanSchema.optional(),
  inputs: z.array(z.tuple([z.number(), z.string(), z.number(), z.number()])),
  seeks: z.array(z.tuple([z.number(), z.number(), z.string()])),
  frames: z.array(gestureFrameSchema),
  before: viewSchema,
  after: viewSchema,
});

export type GestureRun = z.infer<typeof gestureRunSchema>;
