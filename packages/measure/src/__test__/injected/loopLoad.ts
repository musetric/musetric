import {
  type EngineMeasured,
  getActiveRecording,
  isPlaying,
  type VoiceOctave,
} from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import { type PageHooks } from './hooks.js';
import { setOutput } from './output.js';
import { readProjectId, waitForProject } from './project.js';
import { type ProtocolTraffic, watchProtocol } from './protocol.js';
import { epochNow, wait } from './samples.js';
import { readTakePieces } from './temporaryTake.js';

const pollMs = 5;
const turnTimeoutFactor = 3;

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

export type LoopReadingKind = 'start' | 'middle' | 'turn';

export type LoopReading = {
  kind: LoopReadingKind;
  at: number;
  position: number;
  longestCallbackMicros: number;
  underruns: number;
};

export type CallbackTimes = NonNullable<EngineMeasured['callbackTimes']>;

export type LoopLoadRun = {
  sampleRate: number;
  fromFrame: number;
  toFrame: number;
  tempo: number;
  semitones: number;
  voiceOctave: VoiceOctave;
  takesInLoop: number;
  recordingVolume: number;
  readings: LoopReading[];
  callbackTimesFirst: CallbackTimes;
  callbackTimesLast: CallbackTimes;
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
  if (state.loopStage !== undefined) {
    throw new Error('A loop is open in the page: close it first');
  }
  const { frameCount } = state;
  if (frameCount === undefined) {
    throw new Error('The project has no frame count');
  }
  const { sampleRate } = engine.opened;
  const fromFrame = Math.round(options.startSeconds * sampleRate);
  const toFrame = Math.round(
    (options.startSeconds + options.loopSeconds) * sampleRate,
  );
  if (toFrame > frameCount) {
    throw new Error(
      'The song is too short for the loop: choose an earlier --start or a shorter --loop',
    );
  }
  const voiceOctave = toVoiceOctave(options.voiceOctave);
  const projectId = readProjectId();
  const active = getActiveRecording(state);
  const pieces =
    projectId === undefined || active === undefined
      ? []
      : await readTakePieces(projectId, active.id, sampleRate);
  const takesInLoop = pieces.filter(
    (piece) =>
      piece.songStartFrame < toFrame &&
      piece.songStartFrame + piece.frameCount > fromFrame,
  ).length;
  const middleFrame = (fromFrame + toFrame) / 2;
  const passMs = (options.loopSeconds / options.tempo) * 1000;
  const saved = {
    tempoRatio: state.tempoRatio,
    transposeSemitones: state.transposeSemitones,
    voiceOctave: state.voiceOctave,
    range: state.range,
  };
  if (isPlaying(state)) {
    await player.stop();
  }
  const finishProtocol = watchProtocol(hooks);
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
  try {
    await setOutput(hooks, 'silent');
    player.setTempoRatio(options.tempo);
    player.setTransposeSemitones(options.semitones);
    player.setVoiceOctave(voiceOctave);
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
      sampleRate,
      fromFrame,
      toFrame,
      tempo: options.tempo,
      semitones: options.semitones,
      voiceOctave,
      takesInLoop,
      recordingVolume: state.trackVolumes.recording,
      readings,
      callbackTimesFirst: times.first ?? [],
      callbackTimesLast: times.last,
      protocol: await finishProtocol(),
    };
  } finally {
    if (isPlaying(store.get())) {
      await player.stop();
    }
    player.setRange(saved.range);
    player.setTempoRatio(saved.tempoRatio);
    player.setTransposeSemitones(saved.transposeSemitones);
    player.setVoiceOctave(saved.voiceOctave);
  }
};
