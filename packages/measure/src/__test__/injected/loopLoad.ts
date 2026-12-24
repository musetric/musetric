import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import {
  type Engine,
  type EngineMeasured,
  getActiveRecording,
  isPlaying,
  type VoiceOctave,
} from '@musetric/engine';
import axios from 'axios';
import { type MeasureCalls } from '../calls.js';
import { type PageHooks } from './hooks.js';
import { setOutput } from './output.js';
import { readProjectId, waitForProject } from './project.js';
import { type ProtocolTraffic, watchProtocol } from './protocol.js';
import { epochNow, wait } from './samples.js';
import { readTakePieces, withTemporaryRecording } from './temporaryTake.js';

const pollMs = 5;
const turnTimeoutFactor = 3;
const seededToneHz = 220;
const seededToneGain = 0.1;
const seededLeadSeconds = 1;
const seededSettleMs = 3000;

const readMeasured = async (hooks: PageHooks) => {
  const measured = await hooks.measure({});
  const { longestCallbackMicros, callbackTimes } = measured;
  if (longestCallbackMicros === undefined || callbackTimes === undefined) {
    throw new Error(
      'The engine gives no times of its callbacks: run a native engine built with the cargo feature measure',
    );
  }
  return { ...measured, longestCallbackMicros, callbackTimes };
};

const toVoiceOctave = (octave: number): VoiceOctave => {
  if (octave === -1 || octave === 0 || octave === 1) {
    return octave;
  }
  throw new Error('--octave takes -1, 0 or 1');
};

type LoopFrames = {
  projectId: number;
  sampleRate: number;
  songFrameCount: number;
  fromFrame: number;
  toFrame: number;
};

const readLoopFrames = (
  engine: Engine,
  options: MeasureCalls['loopLoad'],
): LoopFrames => {
  const projectId = readProjectId();
  const { frameCount } = engine.store.get();
  if (projectId === undefined || frameCount === undefined) {
    throw new Error('No project is open');
  }
  const { sampleRate } = engine.opened;
  const lead = options.takes > 0 ? seededLeadSeconds : 0;
  const fromFrame = Math.round(options.startSeconds * sampleRate);
  const toFrame = Math.round(
    (options.startSeconds + options.loopSeconds) * sampleRate,
  );
  if (
    options.takes < 0 ||
    options.takes > 2 ||
    options.startSeconds < lead ||
    toFrame + lead * sampleRate > frameCount
  ) {
    throw new Error(
      '--takes takes 0, 1 or 2, and the loop with 1 s around it for its takes must lie in the song',
    );
  }
  return {
    projectId,
    sampleRate,
    songFrameCount: frameCount,
    fromFrame,
    toFrame,
  };
};

const createTone = (frameCount: number, sampleRate: number) => {
  const samples = new Float32Array(frameCount);
  for (let index = 0; index < frameCount; index += 1) {
    samples[index] =
      seededToneGain *
      Math.sin((2 * Math.PI * seededToneHz * index) / sampleRate);
  }
  return samples;
};

const seedTakes = async (
  frames: LoopFrames,
  recordingId: number,
  takes: number,
) => {
  const { projectId, sampleRate, songFrameCount, fromFrame, toFrame } = frames;
  const lead = seededLeadSeconds * sampleRate;
  const middle = Math.round((fromFrame + toFrame) / 2);
  const lastQuarter = Math.round(fromFrame + ((toFrame - fromFrame) * 3) / 4);
  const spans = [
    { startFrame: fromFrame - lead, frameCount: middle - fromFrame + lead },
    { startFrame: lastQuarter, frameCount: toFrame + lead - lastQuarter },
  ].slice(0, takes);
  for (const span of spans) {
    await requestWithAxios(axios, api.recording.insertTake.base, {
      params: { projectId, recordingId },
      data: {
        takeId: crypto.randomUUID(),
        startFrame: span.startFrame,
        tempo: 1,
        transpose: 0,
        octave: 0,
        gainDb: 0,
        movedFrames: 0,
        sampleRate,
        frameCount: songFrameCount,
        samples: new File(
          [createTone(span.frameCount, sampleRate)],
          'take.f32',
          { type: 'application/octet-stream' },
        ),
      },
    });
  }
  await wait(seededSettleMs);
  return spans.map((span) => span.frameCount);
};

export type LoopReadingKind = 'start' | 'middle' | 'turn';

export type LoopReading = {
  kind: LoopReadingKind;
  at: number;
  position: number;
  longestCallbackMicros: number;
  underruns: number;
};

export type CallbackTimes = NonNullable<EngineMeasured['callbackTimes']>;

type PlayedLoop = {
  readings: LoopReading[];
  callbackTimesFirst: CallbackTimes;
  callbackTimesLast: CallbackTimes;
};

const playLoop = async (
  hooks: PageHooks,
  options: MeasureCalls['loopLoad'],
  frames: LoopFrames,
): Promise<PlayedLoop> => {
  const { engine } = hooks;
  const { player, store } = engine;
  const { fromFrame, toFrame } = frames;
  const middleFrame = (fromFrame + toFrame) / 2;
  const passMs = (options.loopSeconds / options.tempo) * 1000;
  const readings: LoopReading[] = [];
  const times: { first?: CallbackTimes; last: CallbackTimes } = { last: [] };
  const read = async (kind: LoopReadingKind, position: number) => {
    const measured = await readMeasured(hooks);
    readings.push({
      kind,
      at: epochNow(),
      position,
      longestCallbackMicros: measured.longestCallbackMicros,
      underruns: measured.underruns,
    });
    times.first ??= measured.callbackTimes;
    times.last = measured.callbackTimes;
  };
  player.setRange({ fromFrame, toFrame });
  await player.playRange('cycle');
  const readPosition = () => engine.position.read();
  let last = readPosition();
  await read('start', last);
  let pastMiddle = last >= middleFrame;
  let turnDeadline = epochNow() + passMs * turnTimeoutFactor;
  let turns = 0;
  while (turns < options.turns) {
    await wait(pollMs);
    const position = readPosition();
    if (position < last - (toFrame - fromFrame) / 2) {
      turns += 1;
      last = position;
      pastMiddle = false;
      turnDeadline = epochNow() + passMs * turnTimeoutFactor;
      await read('turn', position);
    } else if (!pastMiddle && position >= middleFrame) {
      last = position;
      pastMiddle = true;
      await read('middle', position);
    } else {
      last = position;
    }
    if (epochNow() > turnDeadline || !isPlaying(store.get())) {
      throw new Error(
        `The loop stopped turning after ${turns} of ${options.turns} turns`,
      );
    }
  }
  await player.stop();
  return {
    readings,
    callbackTimesFirst: times.first ?? [],
    callbackTimesLast: times.last,
  };
};

export type TakeInLoop = {
  songStartFrame: number;
  frameCount: number;
};

const readTakesInLoop = async (
  engine: Engine,
  frames: LoopFrames,
): Promise<TakeInLoop[]> => {
  const active = getActiveRecording(engine.store.get());
  if (active === undefined) {
    return [];
  }
  const pieces = await readTakePieces(
    frames.projectId,
    active.id,
    frames.sampleRate,
  );
  return pieces
    .filter(
      (piece) =>
        piece.songStartFrame < frames.toFrame &&
        piece.songStartFrame + piece.frameCount > frames.fromFrame,
    )
    .map((piece) => ({
      songStartFrame: piece.songStartFrame,
      frameCount: piece.frameCount,
    }));
};

export type LoopLoadRun = PlayedLoop & {
  sampleRate: number;
  fromFrame: number;
  toFrame: number;
  tempo: number;
  semitones: number;
  voiceOctave: VoiceOctave;
  seededFrames: number[];
  takesInLoop: TakeInLoop[];
  recordingVolume: number;
  protocol: ProtocolTraffic;
};

export const measureLoopLoad = async (
  hooks: PageHooks,
  options: MeasureCalls['loopLoad'],
): Promise<LoopLoadRun> => {
  const { engine } = hooks;
  const { player, store } = engine;
  await waitForProject(engine);
  const state = store.get();
  if (state.range !== undefined) {
    throw new Error('A loop is open in the page: close it first');
  }
  const frames = readLoopFrames(engine, options);
  const voiceOctave = toVoiceOctave(options.voiceOctave);
  const saved = {
    tempoRatio: state.tempoRatio,
    transposeSemitones: state.transposeSemitones,
    voiceOctave: state.voiceOctave,
    recordingVolume: state.trackVolumes.recording,
  };
  if (isPlaying(state)) {
    await player.stop();
  }
  const run = async (seededFrames: number[]): Promise<LoopLoadRun> => {
    const finishProtocol = watchProtocol(hooks);
    try {
      await setOutput(hooks, 'silent');
      player.setTempoRatio(options.tempo);
      player.setTransposeSemitones(options.semitones);
      player.setVoiceOctave(voiceOctave);
      if (seededFrames.length > 0) {
        player.setTrackVolume('recording', 1);
      }
      const played = await playLoop(hooks, options, frames);
      return {
        ...played,
        sampleRate: frames.sampleRate,
        fromFrame: frames.fromFrame,
        toFrame: frames.toFrame,
        tempo: options.tempo,
        semitones: options.semitones,
        voiceOctave,
        seededFrames,
        takesInLoop: await readTakesInLoop(engine, frames),
        recordingVolume: store.get().trackVolumes.recording,
        protocol: await finishProtocol(),
      };
    } finally {
      if (isPlaying(store.get())) {
        await player.stop();
      }
      player.setRange(undefined);
      player.setTempoRatio(saved.tempoRatio);
      player.setTransposeSemitones(saved.transposeSemitones);
      player.setVoiceOctave(saved.voiceOctave);
      player.setTrackVolume('recording', saved.recordingVolume);
    }
  };
  if (options.takes === 0) {
    return run([]);
  }
  return withTemporaryRecording(engine, frames.projectId, async (recordingId) =>
    run(await seedTakes(frames, recordingId, options.takes)),
  );
};
