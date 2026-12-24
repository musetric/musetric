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
  'wordAtLineEnd',
  'wordsOfLine',
  'loopStart',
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

const gesturePressSchema = z.strictObject({
  by: z.enum(['button', 'space']),
  afterMs: z.number(),
});

export type GesturePress = z.infer<typeof gesturePressSchema>;

export const gestureSchema = z.strictObject({
  place: placeSchema,
  inLoop: z.boolean(),
  stopped: z.boolean(),
  action: actionSchema,
  press: gesturePressSchema.optional(),
  aloneMs: z.number().optional(),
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

const frameSchema = z.object({
  at: z.number(),
  frameIndex: z.number(),
  playing: z.boolean(),
  held: z.boolean(),
  bar: z.number().optional(),
  tracks: z.number().optional(),
});

export type GestureFrame = z.infer<typeof frameSchema>;

const inputSchema = z.object({
  at: z.number(),
  type: z.string(),
  x: z.number(),
  y: z.number(),
});

const seekSchema = z.object({
  at: z.number(),
  frameIndex: z.number(),
  origin: z.string(),
});

const soundSchema = z.object({
  at: z.number(),
  frameIndex: z.number(),
  rate: z.number(),
});

export type GestureSound = z.infer<typeof soundSchema>;

export const gestureRunSchema = z.object({
  sampleRate: z.number(),
  frameCount: z.number(),
  place: z.object({ width: z.number(), height: z.number() }),
  pictureWidth: z.number(),
  tracksWidth: z.number().optional(),
  words: spanSchema.optional(),
  inputs: z.array(inputSchema),
  pressedAt: z.number().optional(),
  seeks: z.array(seekSchema),
  sounds: z.array(soundSchema),
  frames: z.array(frameSchema),
  before: viewSchema,
  after: viewSchema,
});

export type GestureRun = z.infer<typeof gestureRunSchema>;
