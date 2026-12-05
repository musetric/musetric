import { Channel, invoke, type InvokeArgs } from '@tauri-apps/api/core';
import { z } from 'zod';
import { readAndroidClockOffset } from '../audioSession/android.js';
import { probeClockOffset } from '../audioSession/clockOffset.js';
import { type NativeInputAccess } from '../audioSession/engineAudioSession.js';
import { type HostedTakeStart } from '../project/protocol.cross.js';
import { type EngineRange } from '../protocol.cross.js';

const openedSchema = z.object({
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

const takeEndedSchema = z.object({
  type: z.literal('takeEnded'),
  takeId: z.string(),
  kept: z.enum(['recording', 'unsaved', 'nothing']),
  refusal: z.enum(['busy', 'failed', 'ended', 'microphone']).optional(),
  lostSeconds: z.number(),
});

const eventSchema = z.union([
  z.object({ type: z.literal('events'), words: z.array(wordSchema) }),
  z.object({ type: z.literal('failed'), reason: z.string() }),
  z.object({ type: z.literal('reopened'), report: z.string() }),
  z.object({ type: z.literal('closed'), reason: z.string() }),
  z.object({ type: z.literal('ask'), number: z.number() }),
  takeEndedSchema,
  clockSchema,
]);

const openedInputSchema = z.object({
  deviceId: z.string(),
  latencyFrames: z.number(),
});

const measuredSchema = z.object({
  output: z.string(),
  underruns: z.number(),
  allocations: z.number(),
  callbackTimes: z.array(z.tuple([z.number(), z.number()])),
  takeFramesSent: z.number(),
});

export type NativeClock = z.infer<typeof clockSchema>;

type NativeEngineWindow = Window & { musetricNativeEngine?: true };

export const nativeEngineChosen = (): boolean => {
  const target: NativeEngineWindow = window;
  return target.musetricNativeEngine === true;
};

const call = async (command: string, args?: InvokeArgs) =>
  invoke<unknown>(`plugin:engine|${command}`, args).catch((error: unknown) => {
    throw typeof error === 'string' ? new Error(error) : error;
  });

const answerEngine = (number: number) => {
  call('answer', { number }).catch((error: unknown) => {
    console.error('The native engine did not take the answer', error);
  });
};

const createRequest = (): typeof call => {
  let turn: Promise<unknown> = Promise.resolve();
  return async (command, args) => {
    const send = async () => call(command, args);
    const answer = turn.then(send, send);
    turn = answer;
    return answer;
  };
};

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

export type NativeOpened = z.infer<typeof openedSchema> & {
  clockOffsetMs: number;
};

export type NativeOpenedInput = z.infer<typeof openedInputSchema>;

export type NativeTakeStart = HostedTakeStart & {
  recordingId: number;
  frameCount: number;
};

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
  openMicrophone: (
    deviceId: string | undefined,
    phone: NativeInputAccess,
  ) => Promise<NativeOpenedInput>;
  closeMicrophone: () => Promise<void>;
  setInputGain: (gain: number) => Promise<void>;
  startTake: (words: number[], take: NativeTakeStart) => Promise<void>;
};

export const createNativeBridge = (): NativeBridge => {
  const request = createRequest();
  const requestInput = createRequest();
  const listeners = new Set<(event: NativeEvent) => void>();
  return {
    open: async () => {
      const channel = new Channel<unknown>();
      channel.onmessage = (message) => {
        const event = readNativeEvent(message);
        if (event.type === 'ask') {
          answerEngine(event.number);
          return;
        }
        for (const listener of listeners) {
          listener(event);
        }
      };
      const opened = openedSchema.parse(
        await request('open', { onEvent: channel }),
      );
      const clockOffsetMs =
        readAndroidClockOffset() ??
        (await probeClockOffset(async () =>
          z.number().parse(await request('clock')),
        ));
      return { ...opened, clockOffsetMs };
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
    openMicrophone: async (deviceId, phone) =>
      openedInputSchema.parse(
        await requestInput('open_microphone', { deviceId, phone }),
      ),
    closeMicrophone: async () => {
      await requestInput('close_microphone');
    },
    setInputGain: async (gain) => {
      await requestInput('set_input_gain', { gain });
    },
    startTake: async (words, take) => {
      await request('start_take', { words, take });
    },
  };
};
