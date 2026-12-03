import {
  Channel,
  invoke,
  type InvokeArgs,
  isTauri,
} from '@tauri-apps/api/core';
import { z } from 'zod';
import { type EngineRange } from '../protocol.cross.js';

const openedSchema = z.object({
  sampleRate: z.number(),
  burstFrames: z.number(),
  bufferFrames: z.number(),
  capacityFrames: z.number(),
  exclusive: z.boolean(),
  deviceId: z.number(),
  output: z.string(),
});

const clockSchema = z.object({
  type: z.literal('clock'),
  frame: z.number(),
  nanos: z.number(),
  written: z.number(),
  readNanos: z.number(),
  xruns: z.number(),
  bufferFrames: z.number(),
  burstFrames: z.number(),
});

const wordSchema = z
  .union([z.number(), z.enum(['Infinity', '-Infinity', 'NaN'])])
  .transform(Number);

const eventSchema = z.union([
  z.object({ type: z.literal('events'), words: z.array(wordSchema) }),
  z.object({ type: z.literal('failed'), reason: z.string() }),
  clockSchema,
]);

const measuredSchema = z.object({
  output: z.string(),
  underruns: z.number(),
  allocations: z.number(),
  takeFramesSent: z.number(),
});

export type NativeClock = z.infer<typeof clockSchema>;
export const nativeEngineChosen = (): boolean =>
  import.meta.env.frontendNativeEngine === 'true' &&
  isTauri() &&
  navigator.userAgent.includes('Android');

const request = async (command: string, args?: InvokeArgs) =>
  invoke<unknown>(`plugin:engine|${command}`, args).catch((error: unknown) => {
    throw typeof error === 'string' ? new Error(error) : error;
  });

export type NativeEvent = z.infer<typeof eventSchema>;

export const readNativeEvent = (message: unknown): NativeEvent => {
  const parsed = eventSchema.safeParse(message);
  return parsed.success
    ? parsed.data
    : {
        type: 'failed',
        reason: `The page could not read what the native engine posted: ${parsed.error.message}`,
      };
};

export type NativeMeasured = z.infer<typeof measuredSchema>;

export type NativeLayout = {
  frameCount: number;
  pageStarts: number[];
};

export type NativeTake = NativeLayout & {
  track: number;
  blob: string;
  songStartFrame: number;
  tempo: number;
  transpose: number;
  octave: number;
  sounding: boolean;
};

export type NativeMount = {
  projectId: number;
  frameCount: number;
  stems: NativeLayout[];
  takes: NativeTake[];
  residentPageLimit: number;
};

export type NativeMetronome = {
  beats: number[];
  downbeats: number[];
  enabled: boolean;
  volume: number;
};

export type NativeOpened = z.infer<typeof openedSchema>;

export type NativeBridge = {
  open: () => Promise<NativeOpened>;
  close: () => Promise<void>;
  listen: (listener: (event: NativeEvent) => void) => () => void;
  command: (words: number[]) => Promise<void>;
  mount: (mount: NativeMount) => Promise<void>;
  setTakes: (takes: NativeTake[], residentPageLimit: number) => Promise<void>;
  unmount: () => Promise<void>;
  metronome: (metronome: NativeMetronome) => Promise<void>;
  target: (frame: number, loop: EngineRange | undefined) => Promise<void>;
  measure: (
    gain: number | undefined,
    fault: boolean,
  ) => Promise<NativeMeasured>;
};

export const createNativeBridge = (): NativeBridge => {
  const listeners = new Set<(event: NativeEvent) => void>();
  return {
    open: async () => {
      const channel = new Channel<unknown>();
      channel.onmessage = (message) => {
        const event = readNativeEvent(message);
        for (const listener of listeners) {
          listener(event);
        }
      };
      return openedSchema.parse(await request('open', { onEvent: channel }));
    },
    close: async () => {
      await request('close');
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    command: async (words) => {
      await request('command', { words });
    },
    mount: async (mount) => {
      await request('mount', { mount });
    },
    setTakes: async (takes, residentPageLimit) => {
      await request('set_takes', { takes, residentPageLimit });
    },
    unmount: async () => {
      await request('unmount');
    },
    metronome: async (metronome) => {
      await request('metronome', { metronome });
    },
    target: async (frame, loop) => {
      await request('target', {
        window: { frame, loopFrom: loop?.fromFrame, loopTo: loop?.toFrame },
      });
    },
    measure: async (gain, fault) =>
      measuredSchema.parse(await request('measure', { gain, fault })),
  };
};
