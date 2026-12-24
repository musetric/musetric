import { Channel, invoke, type InvokeArgs } from '@tauri-apps/api/core';
import { z } from 'zod';
import { type NativePhone } from '../audioSession/engineAudioSession.js';
import {
  recordingLatencyCalibrationClickVerdicts,
  recordingLatencyCalibrationOutcomeKinds,
} from '../calibration/protocol.cross.js';
import { type MonitoringBridge } from '../monitoring/protocol.js';
import { type HostedTakeStart } from '../project/protocol.cross.js';
import { type EngineRange } from '../protocol.cross.js';
import { probeClockOffset, readEngineClockOffset } from './engineClock.js';
import { createListeners } from './listeners.js';
import { measuredSchema, type NativeMeasured } from './measured.js';
import {
  createMonitoringBridge,
  monitoringLostSchema,
  monitoringSchema,
} from './monitoringBridge.js';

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
  processed: z.boolean(),
  stand: z.number().optional(),
});

const wordSchema = z
  .union([z.number(), z.enum(['Infinity', '-Infinity', 'NaN'])])
  .transform(Number);

const takeEndedSchema = z.object({
  type: z.literal('takeEnded'),
  takeId: z.string(),
  kept: z.enum(['recording', 'unsaved', 'nothing']),
  refusal: z
    .enum(['busy', 'failed', 'ended', 'microphone', 'output'])
    .optional(),
  lostSeconds: z.number(),
});

const loopTryEndedSchema = z.object({
  type: z.literal('loopTryEnded'),
  takeId: z.string(),
  startFrame: z.number().optional(),
  refusal: z.enum(['ended', 'microphone', 'output']).optional(),
  lostSeconds: z.number(),
});

const verdictSchema = z.enum(recordingLatencyCalibrationClickVerdicts);

const clickSchema = z.object({
  clickIndex: z.number(),
  peak: z.object({
    clickFrame: z.number(),
    onsetFrame: z.number(),
    peakValue: z.number(),
    noiseValue: z.number(),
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

const calibrationSchema = z.object({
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
      roundTripFrameCount: z.number().optional(),
    }),
    z.object({ kind: z.literal('failed'), reason: z.string() }),
  ]),
});

const eventSchema = z.union([
  z.object({ type: z.literal('events'), words: z.array(wordSchema) }),
  z.object({ type: z.literal('failed'), reason: z.string() }),
  z.object({ type: z.literal('reopened'), report: z.string() }),
  z.object({ type: z.literal('closed'), reason: z.string() }),
  z.object({ type: z.literal('ask'), number: z.number() }),
  z.object({ type: z.literal('inputLevel'), level: z.number() }),
  z.object({
    type: z.literal('roundTrip'),
    microphone: z.number(),
    latencyFrames: z.number(),
  }),
  z.object({
    type: z.literal('microphoneLost'),
    microphone: z.number(),
    reason: z.string(),
  }),
  monitoringSchema,
  monitoringLostSchema,
  calibrationSchema,
  takeEndedSchema,
  loopTryEndedSchema,
  clockSchema,
]);

const openedInputSchema = z.object({
  microphone: z.number(),
  deviceId: z.string(),
  latencyFrames: z.number(),
});

const planSchema = z.object({
  clickCount: z.number(),
  seconds: z.number(),
});

export type NativeClock = z.infer<typeof clockSchema>;

type NativeEngineWindow = Window & { musetricNativeEngine?: true };

export const nativeEngineChosen = (): boolean => {
  const target: NativeEngineWindow = window;
  return target.musetricNativeEngine === true;
};

const androidRefusalSchema = z.object({ message: z.string() });

const toError = (error: unknown) => {
  if (typeof error === 'string') {
    return new Error(error);
  }
  const refusal = androidRefusalSchema.safeParse(error);
  return refusal.success ? new Error(refusal.data.message) : error;
};

export const call = async (command: string, args?: InvokeArgs) =>
  invoke<unknown>(`plugin:engine|${command}`, args).catch((error: unknown) => {
    throw toError(error);
  });

export const readClockOffsetMs = async () =>
  readEngineClockOffset() ??
  (await probeClockOffset(async () => z.number().parse(await call('clock'))));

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

const readSamples = (answer: unknown) =>
  new Float32Array(z.instanceof(ArrayBuffer).parse(answer));

export type NativeLayout = {
  frameCount: number;
  pageStarts: number[];
};

export type NativeTakeSound = { blob: string } | { loopTry: string };

export type NativeTake = NativeLayout & {
  track: number;
  sound: NativeTakeSound;
  songStartFrame: number;
  movedFrames: number;
  tempo: number;
  transpose: number;
  octave: number;
  gainDb: number;
  correctionDb: number;
  take: number;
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

export type NativeBridge = MonitoringBridge & {
  open: () => Promise<NativeOpened>;
  freshSnapshot: () => boolean | undefined;
  close: () => Promise<void>;
  chooseOutput: (deviceId: string | undefined) => Promise<void>;
  listen: (listener: (event: NativeEvent) => void) => () => void;
  listenHeard: (listener: (chunk: ArrayBuffer) => void) => () => void;
  tapInput: (tapped: boolean) => Promise<void>;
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
    phone: NativePhone,
  ) => Promise<NativeOpenedInput>;
  closeMicrophone: (microphone: number) => Promise<void>;
  setInputGain: (gain: number) => Promise<void>;
  startTake: (words: number[], take: NativeTakeStart) => Promise<void>;
  startLoopTry: (
    words: number[],
    projectId: number,
    takeId: string,
  ) => Promise<void>;
  readLoopTry: (takeId: string) => Promise<Float32Array<ArrayBuffer>>;
  takeLoopTrySong: (takeId: string) => Promise<Float32Array<ArrayBuffer>>;
  keepLoopTries: (takeIds: string[]) => Promise<void>;
  watchInputLevel: (watched: boolean) => Promise<void>;
  calibrate: (
    searchOffsetFrames: number,
  ) => Promise<z.infer<typeof planSchema>>;
  stopCalibration: () => Promise<void>;
};

export const createNativeBridge = (): NativeBridge => {
  const request = createRequest();
  const requestInput = createRequest();
  const requestMonitoring = createRequest();
  const events = createListeners<[event: NativeEvent]>();
  const heard = createListeners<[chunk: ArrayBuffer]>();
  const openings = createListeners<[]>();
  let output: string | undefined = undefined;
  let freshSnapshot: boolean | undefined = undefined;
  let measureGain: number | undefined =
    import.meta.env.frontendMeasure === 'true' ? 1 : undefined;
  return {
    ...createMonitoringBridge(
      requestMonitoring,
      events.listen,
      openings.listen,
    ),
    open: async () => {
      freshSnapshot = undefined;
      const channel = new Channel<unknown>();
      channel.onmessage = (message) => {
        const event = readNativeEvent(message);
        if (event.type === 'ask') {
          answerEngine(event.number);
          return;
        }
        events.tell(event);
      };
      const heardChannel = new Channel<ArrayBuffer>();
      heardChannel.onmessage = heard.tell;
      const opened = openedSchema.parse(
        await request('open', {
          onEvent: channel,
          onHeard: heardChannel,
          output,
        }),
      );
      openings.tell();
      if (measureGain !== undefined) {
        const measured = measuredSchema.parse(
          await request('measure', { gain: measureGain, fault: false }),
        );
        freshSnapshot = measured.freshSnapshot ?? false;
      }
      return { ...opened, clockOffsetMs: await readClockOffsetMs() };
    },
    freshSnapshot: () => freshSnapshot,
    close: async () => {
      await request('close');
    },
    chooseOutput: async (deviceId) => {
      await request('choose_output', { output: deviceId });
      output = deviceId;
    },
    listen: events.listen,
    listenHeard: heard.listen,
    tapInput: async (tapped) => {
      await call('tap_input', { tapped });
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
    measure: async (gain, fault) => {
      measureGain = gain ?? measureGain;
      return measuredSchema.parse(await request('measure', { gain, fault }));
    },
    openMicrophone: async (deviceId, phone) =>
      openedInputSchema.parse(
        await requestInput('open_microphone', { deviceId, phone }),
      ),
    closeMicrophone: async (microphone) => {
      await requestInput('close_microphone', { microphone });
    },
    setInputGain: async (gain) => {
      await requestInput('set_input_gain', { gain });
    },
    startTake: async (words, take) => {
      await request('start_take', { words, take });
    },
    startLoopTry: async (words, projectId, takeId) => {
      await request('start_loop_try', { words, projectId, takeId });
    },
    readLoopTry: async (takeId) =>
      readSamples(await call('read_loop_try', { takeId })),
    takeLoopTrySong: async (takeId) =>
      readSamples(await call('take_loop_try_song', { takeId })),
    keepLoopTries: async (takeIds) => {
      await request('keep_loop_tries', { takeIds });
    },
    watchInputLevel: async (watched) => {
      await requestInput('watch_input_level', { watched });
    },
    calibrate: async (searchOffsetFrames) =>
      planSchema.parse(await requestInput('calibrate', { searchOffsetFrames })),
    stopCalibration: async () => {
      await requestInput('stop_calibration');
    },
  };
};
