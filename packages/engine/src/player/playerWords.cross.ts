import { type StemType, stemTypes } from '@musetric/audio/es';
import { PlayerCommandKind, PlayerMotionKind } from '@musetric/dsp/stretch';
import {
  type EngineCommandMethods,
  type EngineEventMethods,
  type EngineLatency,
  type EngineLoopTurn,
  type EnginePlayheadMethods,
  type EngineRange,
} from '../protocol.cross.js';

type PlayingMessage = Parameters<EngineEventMethods['setPlaying']>[0];
type PlayerMotion = PlayingMessage['motion'];
const motions: PlayerMotion[] = [];
motions[PlayerMotionKind.Stopped] = 'stopped';
motions[PlayerMotionKind.Rolling] = 'rolling';
motions[PlayerMotionKind.Held] = 'held';
motions[PlayerMotionKind.Buffering] = 'buffering';

export const ackWordCount = 9;
export const playheadWordCount = 14;
export const windowWordCount = 5;
export const loopTurnWordCount = 5;

export const readLoop = (
  words: Float64Array,
  at: number,
): EngineRange | undefined =>
  words[at] === 1
    ? { fromFrame: words[at + 1], toFrame: words[at + 2] }
    : undefined;

export const readAck = (words: Float64Array, at: number): PlayingMessage => ({
  command: words[at + 1],
  playing: words[at + 2] === 1,
  motion: motions[words[at + 3]],
  frameIndex: words[at + 4],
  revision: words[at + 5],
  positionJump: words[at + 6] === 1 ? true : undefined,
  glide: words[at + 7] === 1 ? true : undefined,
  pauses: words[at + 8],
});

export const readLoopTurn = (
  words: Float64Array,
  at: number,
): EngineLoopTurn => ({
  revision: words[at + 1],
  fromFrame: words[at + 2],
  toFrame: words[at + 3],
  outputFrame: words[at + 4],
});

type PlayheadLine = Parameters<EnginePlayheadMethods['publish']>[0];

export const readLine = (words: Float64Array, at: number): PlayheadLine => {
  const line = {
    frameIndex: words[at + 1],
    revision: words[at + 2],
    outputFrame: words[at + 3],
    startOutputFrame: words[at + 4],
    rate: words[at + 5],
    endFrame: words[at + 6],
    command: words[at + 12],
  };
  if (words[at] !== 1) {
    return line;
  }
  return {
    ...line,
    outputOffset: words[at + 7] === 1 ? words[at + 8] : undefined,
    loop: readLoop(words, at + 9),
  };
};

export type TrackVolumes = Partial<Record<StemType, number>>;

type Command<Name extends keyof EngineCommandMethods> = Parameters<
  EngineCommandMethods[Name]
>[0];

type OutputClockMessage = { outputOffset: number };

export const commandWords = {
  play: (message: Command<'play'> & EngineLatency) => [
    PlayerCommandKind.Play,
    message.command,
    message.revision,
    message.latencyFrameCount,
    message.inputLatencyFrameCount,
    message.pauses,
  ],
  stop: (message: Command<'stop'>) => [
    PlayerCommandKind.Stop,
    message.command,
    message.revision,
    message.frameIndex,
  ],
  setFrozen: (message: Command<'setFrozen'>) => [
    PlayerCommandKind.SetFrozen,
    message.command,
    message.frozen ? 1 : 0,
  ],
  seek: (message: Command<'seek'>) => [
    PlayerCommandKind.Seek,
    message.command,
    message.revision,
    message.frameIndex,
  ],
  setLatency: (message: EngineLatency) => [
    PlayerCommandKind.SetLatency,
    message.latencyFrameCount,
    message.inputLatencyFrameCount,
  ],
  setOutputClock: (message: OutputClockMessage) => [
    PlayerCommandKind.SetOutputOffset,
    message.outputOffset,
  ],
  setTransposeSemitones: (message: Command<'setTransposeSemitones'>) => [
    PlayerCommandKind.SetTranspose,
    message.transposeSemitones,
  ],
  setVoiceOctave: (message: Command<'setVoiceOctave'>) => [
    PlayerCommandKind.SetVoice,
    message.voiceOctave,
    message.shifted ? 1 : 0,
  ],
  setTempoRatio: (message: Command<'setTempoRatio'>) => [
    PlayerCommandKind.SetTempo,
    message.tempoRatio,
  ],
  setVolumes: (volumes: TrackVolumes) => [
    PlayerCommandKind.SetVolumes,
    ...stemTypes.map((stem) => volumes[stem] ?? 1),
  ],
  setRecordingVolume: (message: Command<'setRecordingVolume'>) => [
    PlayerCommandKind.SetRecordingVolume,
    message.volume,
  ],
  setLimiter: (message: Command<'setLimiter'>) => [
    PlayerCommandKind.SetLimiter,
    message.enabled ? 1 : 0,
  ],
  setRange: (message: Command<'setRange'>) => [
    PlayerCommandKind.SetRange,
    message.command,
    message.range ? 1 : 0,
    message.range?.fromFrame ?? 0,
    message.range?.toFrame ?? 0,
    message.repeat === 'once' ? 1 : 0,
    message.stopFrame === undefined ? 0 : 1,
    message.stopFrame ?? 0,
  ],
  startRecording: (
    take: number,
    message: Command<'startRecording'> & EngineLatency,
  ) => [
    PlayerCommandKind.StartRecording,
    take,
    message.revision,
    message.latencyFrameCount,
    message.inputLatencyFrameCount,
    message.frameIndex,
    message.pass === true ? 1 : 0,
  ],
  flushRecording: () => [PlayerCommandKind.FlushRecording],
  moveRun: (message: Command<'moveRun'>) => [
    PlayerCommandKind.MoveRun,
    message.run,
    message.shift,
  ],
  mount: (frameCount: number) => [PlayerCommandKind.Mount, frameCount],
  unmount: () => [PlayerCommandKind.Unmount],
};
