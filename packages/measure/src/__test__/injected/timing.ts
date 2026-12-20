import { isPlaying } from '@musetric/engine';
import { isTauri } from '@tauri-apps/api/core';
import { type MeasureCalls } from '../calls.js';
import {
  type FreshTakeClicks,
  maximumFreshWindowSamples,
} from '../freshTake.js';
import { type TakeSource } from '../take.js';
import { type PageHooks } from './hooks.js';
import { type MeasureLatency, readMeasureLatency } from './latency.js';
import { setOutput } from './output.js';
import { type ProtocolTraffic, watchProtocol } from './protocol.js';
import { encodeSamples, epochNow, joinSamples, wait } from './samples.js';
import {
  applySettings,
  type CursorAtStop,
  recordTemporaryTake,
  saveSettings,
  type TakeProbe,
  type TemporaryTake,
} from './temporaryTake.js';
import { whileIdle } from './whileIdle.js';

const minimumBeatCount = 8;
const startBeforeBeatSeconds = 0.15;
const latencyReadDelayMs = 2000;
const seekSettleMs = 300;
const stopPlayMs = 3000;
const stopTailMs = 1000;
const freshMode = (
  hooks: PageHooks,
  options: MeasureCalls['timing'],
): 'enabled' | 'budget' | 'unavailable' => {
  const { engine } = hooks;
  if (
    !engine.supports('recording') ||
    engine.opened.engine !== 'native' ||
    !isTauri() ||
    options.over
  )
    return 'unavailable';
  if (
    (options.seconds + 1) * engine.opened.sampleRate >
    maximumFreshWindowSamples
  )
    return 'budget';
  const available = hooks.freshSnapshot?.();
  if (available === undefined)
    throw new Error('The fresh take capability was not initialized');
  return available ? 'enabled' : 'unavailable';
};

const getStartFrame = (beats: readonly number[], sampleRate: number) => {
  if (beats.length < minimumBeatCount) {
    throw new Error('The song has too few beats for the timing measurement');
  }
  const beat = beats[Math.floor(beats.length / 3)];
  return Math.round((beat - startBeforeBeatSeconds) * sampleRate);
};

type CapturedAudio = {
  sampleRate: number;
  samples: string;
  chunks: [offset: number, epochMs: number][];
};

const listenCaptured = (hooks: PageHooks) => {
  const parts: Float32Array[] = [];
  const chunks: CapturedAudio['chunks'] = [];
  let { sampleRate } = hooks.engine.opened;
  let length = 0;
  const unsubscribe = hooks.listenCaptured((chunk) => {
    sampleRate = chunk.sampleRate;
    chunks.push([length, performance.timeOrigin + chunk.startMs]);
    parts.push(chunk.samples.slice());
    length += chunk.samples.length;
  });
  return (): CapturedAudio => {
    unsubscribe();
    return { sampleRate, samples: encodeSamples(joinSamples(parts)), chunks };
  };
};

const openCapture = async (hooks: PageHooks) => {
  if (!hooks.openCapture) {
    throw new Error(
      'The page has no measure capture: only the Android, Windows and Mac apps have one',
    );
  }
  return hooks.openCapture(hooks.engine.opened.sampleRate);
};

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

type HeardTake = { close: () => void; unheard?: string };

const hearNativeTake = async (
  hooks: PageHooks,
  unheard: boolean,
  sanitize = false,
): Promise<HeardTake> => {
  if (hooks.engine.opened.engine !== 'native') {
    return { close: () => undefined };
  }
  if (unheard) {
    return { close: () => undefined, unheard: 'asked by --unheard' };
  }
  if (!hooks.openCapture) {
    return {
      close: () => undefined,
      unheard: 'the page has no measure capture',
    };
  }
  try {
    const close = await openCapture(hooks);
    let open = true;
    return {
      close: () => {
        if (open) {
          open = false;
          close();
        }
      },
    };
  } catch (error) {
    return {
      close: () => undefined,
      unheard: sanitize
        ? 'the measure capture did not open'
        : `the measure capture did not open: ${describe(error)}`,
    };
  }
};

const hearTimingTake = async (
  hooks: PageHooks,
  options: MeasureCalls['timing'],
  mode: ReturnType<typeof freshMode>,
  stopVersion: number | undefined,
): Promise<HeardTake | undefined> => {
  if (!hooks.engine.supports('recording')) return undefined;
  if (mode !== 'enabled') return hearNativeTake(hooks, options.unheard);
  return whileIdle(
    hooks.engine,
    async () => hearNativeTake(hooks, options.unheard, true),
    (result) => result.close(),
    () => hooks.engine.player.measureStopVersion?.() !== stopVersion,
  );
};

type HeardPlay = {
  startFrame: number;
  seconds: number;
  tempo: number;
};

const playHeard = async (
  hooks: PageHooks,
  play: HeardPlay,
  probe: TakeProbe,
) => {
  const { engine } = hooks;
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  const saved = saveSettings(engine);
  try {
    applySettings(engine, {
      ...saved,
      trackVolumes: { lead: 0, backing: 0, instrumental: 0, recording: 0 },
      metronomeEnabled: true,
      metronomeVolume: 1,
      tempoRatio: play.tempo,
    });
    engine.player.seek(play.startFrame, 'player');
    await wait(seekSettleMs);
    await setOutput(hooks, 'aloud');
    const close = await openCapture(hooks);
    let stopProbe: (() => void) | undefined = undefined;
    try {
      stopProbe = probe();
      await engine.player.play();
      await wait(play.seconds * 1000);
    } finally {
      await engine.player.stop();
      stopProbe?.();
      close();
    }
  } finally {
    applySettings(engine, saved);
  }
};

const measureStop = async (hooks: PageHooks, startFrame: number) => {
  const { engine } = hooks;
  const saved = saveSettings(engine);
  try {
    applySettings(engine, {
      ...saved,
      trackVolumes: { lead: 1, backing: 1, instrumental: 1, recording: 0 },
      metronomeEnabled: false,
      tempoRatio: 1,
    });
    engine.player.seek(startFrame, 'player');
    await wait(seekSettleMs);
    await setOutput(hooks, 'aloud');
    const finish = listenCaptured(hooks);
    const close = await openCapture(hooks);
    let stopEpochMs = 0;
    try {
      await engine.player.play();
      await wait(stopPlayMs);
      stopEpochMs = epochNow();
      await engine.player.stop();
      await wait(stopTailMs);
    } finally {
      close();
    }
    return { stopEpochMs, captured: finish() };
  } finally {
    applySettings(engine, saved);
  }
};

export type TimingRun = {
  sampleRate: number;
  tempo: number;
  startFrame: number;
  beatFrames: number[];
  playhead: [epochMs: number, frameIndex: number, playing: number][];
  captured: CapturedAudio;
  unheard?: string;
  over?: boolean;
  fresh?: FreshTakeClicks;
  freshUnavailable?: 'budget' | 'ambiguous';
  take?: {
    firstFrame: number;
    samples: string;
    source: TakeSource;
    endFrame?: number;
    cursorAtStop: CursorAtStop;
  };
  stop?: { stopEpochMs: number; captured: CapturedAudio };
  latency: MeasureLatency;
  latencyDuring?: MeasureLatency;
  protocol: ProtocolTraffic;
};

export const measureTimingTake = async (
  hooks: PageHooks,
  options: MeasureCalls['timing'],
): Promise<TimingRun> => {
  const { engine } = hooks;
  const { sampleRate } = engine.opened;
  const beats = engine.store.get().metronomeBeats;
  const startFrame = getStartFrame(beats, sampleRate);
  const latency = readMeasureLatency(engine);
  const finishProtocol = watchProtocol(hooks);
  const playhead: TimingRun['playhead'] = [];
  const heard: { captured?: CapturedAudio } = {};
  let latencyDuring: MeasureLatency | undefined = undefined;

  const records = engine.supports('recording');
  const mode = freshMode(hooks, options);
  const stopVersion =
    mode === 'enabled' ? engine.player.measureStopVersion?.() : undefined;
  if (mode === 'enabled' && stopVersion === undefined)
    throw new Error('The fresh take stop guard is unavailable');
  const heardTake = await hearTimingTake(hooks, options, mode, stopVersion);

  const probe = () => {
    const unsubscribePlayhead = engine.position.subscribe((frameIndex) => {
      playhead.push([
        epochNow(),
        frameIndex,
        isPlaying(engine.store.get()) ? 1 : 0,
      ]);
    });
    const finishCaptured = listenCaptured(hooks);
    const latencyTimeout = setTimeout(() => {
      latencyDuring = readMeasureLatency(engine);
    }, latencyReadDelayMs);
    return () => {
      clearTimeout(latencyTimeout);
      unsubscribePlayhead();
      heard.captured = finishCaptured();
      heardTake?.close();
    };
  };

  let take: TemporaryTake | undefined = undefined;
  try {
    if (records) {
      take = await recordTemporaryTake(
        hooks,
        {
          projectId: options.projectId,
          startFrame,
          seconds: options.seconds,
          tempo: options.tempo,
          songVolume: 0,
          metronome: true,
          output: 'aloud',
          under: options.over,
          fresh: mode === 'enabled',
          freshStopVersion: stopVersion,
        },
        probe,
      );
    }
  } finally {
    heardTake?.close();
  }
  if (!records) {
    await playHeard(
      hooks,
      { startFrame, seconds: options.seconds, tempo: options.tempo },
      probe,
    );
  }
  const stop = hooks.openCapture
    ? await measureStop(hooks, startFrame)
    : undefined;
  const { captured } = heard;
  if (!captured) {
    throw new Error('The microphone captured nothing');
  }

  return {
    sampleRate,
    tempo: options.tempo,
    startFrame,
    beatFrames: beats.map((beat) => Math.round(beat * sampleRate)),
    playhead,
    captured,
    unheard: heardTake?.unheard,
    over: options.over,
    fresh: take?.fresh,
    freshUnavailable: mode === 'budget' ? 'budget' : take?.freshUnavailable,
    take: take && {
      firstFrame: take.firstFrame,
      samples: encodeSamples(take.samples),
      source: take.source,
      endFrame: take.endFrame,
      cursorAtStop: take.cursorAtStop,
    },
    stop,
    latency,
    latencyDuring,
    protocol: await finishProtocol(),
  };
};
