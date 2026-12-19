import { z } from 'zod';
import { gestureSchema } from './gestureRun.js';
import { measureInputSchema, pointerKindSchema } from './measureInput.js';
import { pressesSchema } from './pressesRun.js';

const idSchema = z.int();
const viewSchema = z.enum(['notes', 'spectrum']);

export const monitoringOutputSchema = z.enum([
  'speaker',
  'wired',
  'usb',
  'usbHeadset',
  'bluetooth',
  'hdmi',
  'other',
]);

export type MonitoringOutput = z.infer<typeof monitoringOutputSchema>;

export const measureCallSchema = z.discriminatedUnion('name', [
  z.strictObject({ name: z.literal('open') }),
  z.strictObject({ name: z.literal('openProject'), projectId: idSchema }),
  z.strictObject({ name: z.literal('latency') }),
  z.strictObject({ name: z.literal('calibrate') }),
  z.strictObject({
    name: z.literal('timing'),
    projectId: idSchema,
    seconds: z.number(),
    tempo: z.number(),
    unheard: z.boolean(),
    over: z.boolean(),
  }),
  z.strictObject({
    name: z.literal('delay'),
    projectId: idSchema,
    seconds: z.number(),
    startSeconds: z.number(),
    view: viewSchema,
  }),
  z.strictObject({
    name: z.literal('cursor'),
    cycles: z.int(),
    startSeconds: z.number(),
  }),
  z.strictObject({
    name: z.literal('seek'),
    seeks: z.int(),
    seed: z.int(),
    startSeconds: z.number(),
    doubleMs: z.number(),
  }),
  z.strictObject({
    name: z.literal('failure'),
    projectId: idSchema,
    fault: z.enum(['caught', 'uncaught']),
    startSeconds: z.number(),
    faultSeconds: z.number(),
  }),
  z.strictObject({ name: z.literal('recovery') }),
  z.strictObject({
    name: z.literal('frameStart'),
    view: viewSchema,
    startSeconds: z.number(),
    playSeconds: z.number(),
  }),
  z.strictObject({ name: z.literal('frameStop') }),
  z.strictObject({ name: z.literal('frameShow'), frameIndex: z.int() }),
  z.strictObject({ name: z.literal('now') }),
  z.strictObject({ name: z.literal('browserCapture'), seconds: z.number() }),
  z.strictObject({
    name: z.literal('take'),
    projectId: idSchema,
    seconds: z.number(),
    startSeconds: z.number(),
    songVolume: z.number(),
  }),
  z.strictObject({
    name: z.literal('tries'),
    projectId: idSchema,
    startSeconds: z.number(),
    loopSeconds: z.number(),
    tries: z.int(),
  }),
  z.strictObject({
    name: z.literal('loopLoad'),
    startSeconds: z.number(),
    loopSeconds: z.number(),
    turns: z.int(),
    tempo: z.number(),
    semitones: z.number(),
    voiceOctave: z.int(),
    takes: z.int(),
  }),
  z.strictObject({
    name: z.literal('plays'),
    startSeconds: z.number(),
    gapsSeconds: z.array(z.number()),
    playSeconds: z.number(),
  }),
  z.strictObject({ name: z.literal('answers'), forget: z.boolean() }),
  z.strictObject({
    name: z.literal('monitor'),
    projectId: idSchema,
    record: z.boolean(),
    seconds: z.number(),
    startSeconds: z.number(),
    level: z.number(),
    route: monitoringOutputSchema.optional(),
    mostDelayMs: z.number().optional(),
    stallSeconds: z.number().optional(),
    stallFrames: z.int(),
  }),
  z.strictObject({ name: z.literal('voiceLevel'), keep: z.boolean() }),
  z.strictObject({
    name: z.literal('speaker'),
    projectId: idSchema,
    seconds: z.number(),
    plug: z.boolean(),
  }),
  z.strictObject({
    name: z.literal('cleaning'),
    projectId: idSchema,
    seconds: z.number(),
  }),
  z.strictObject({
    name: z.literal('gesture'),
    startSeconds: z.number(),
    gesture: gestureSchema,
  }),
  z.strictObject({
    name: z.literal('presses'),
    projectId: idSchema,
    presses: pressesSchema,
  }),
  z.strictObject({ name: z.literal('inputDone'), id: idSchema }),
  z.strictObject({
    name: z.literal('dispatch'),
    input: measureInputSchema,
    pointerType: pointerKindSchema,
  }),
  z.strictObject({ name: z.literal('reload') }),
]);

export type MeasureCall = z.infer<typeof measureCallSchema>;

export type MeasureCalls = {
  [Call in MeasureCall as Call['name']]: Call;
};

export const measureRequestSchema = z.strictObject({
  id: idSchema,
  call: z.unknown(),
});

export const openedSchema = z.strictObject({
  sources: z.string(),
  projectId: idSchema.optional(),
});

export const pageMessageSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('answer'),
    id: idSchema,
    text: z.string(),
    last: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('failed'),
    id: idSchema,
    reason: z.string(),
  }),
  z.strictObject({ kind: z.literal('started') }),
  z.strictObject({
    kind: z.literal('input'),
    id: idSchema,
    input: measureInputSchema,
  }),
]);

export type PageMessage = z.infer<typeof pageMessageSchema>;
