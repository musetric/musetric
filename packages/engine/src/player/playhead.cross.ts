import {
  createHeldPlayheadValue,
  createPlayheadPresenter,
  extrapolatePlayhead,
  type PlayheadBounds,
  type PlayheadValue,
} from '@musetric/transport';
import { type PlayerPort, playheadChannel } from './protocol.cross.js';

export const readEpochMs = (): number =>
  performance.timeOrigin + performance.now();

export type SoundGap = {
  outputFrame: number;
  offsetBefore: number;
  offsetAfter?: number;
};

const isToldAfter = (line: PlayheadValue, gap: SoundGap) =>
  line.outputOffset !== undefined &&
  gap.offsetAfter !== undefined &&
  Math.abs(line.outputOffset - gap.offsetAfter) <
    Math.abs(line.outputOffset - gap.offsetBefore);

export type SentStop = {
  command: number;
  soundingUntilMs: number;
};

export type Playhead = {
  connect: (port: PlayerPort) => void;
  awaitStop: (stop: SentStop) => void;
  followGap: (gap: SoundGap) => void;
  read: () => PlayheadValue;
  readFrameIndex: () => number;
  readShownFrameIndex: () => number;
  readFrameIndexAt: (epochMs: number) => number;
  writeFrameIndex: (frameIndex: number, revision: number) => void;
  lead: (frames: number) => void;
};

type Heard = {
  line: PlayheadValue;
  bounds?: PlayheadBounds;
};

export const createPlayhead = (
  sampleRate: number,
  observe?: (value: PlayheadValue) => void,
): Playhead => {
  let value: PlayheadValue = createHeldPlayheadValue(0, 0);
  let connected: PlayerPort | undefined = undefined;
  let told = false;
  let toldCommand = 0;
  let stop: SentStop | undefined = undefined;
  let gap: SoundGap | undefined = undefined;
  let gapPassed = false;
  let lead = 0;
  const presenter = createPlayheadPresenter(sampleRate);

  const holdAtStop = (epochMs: number) =>
    stop && toldCommand < stop.command
      ? Math.min(epochMs, stop.soundingUntilMs)
      : epochMs;

  const hear = (): Heard => {
    if (!gap) {
      return { line: value };
    }
    const { outputFrame, offsetAfter } = gap;
    if (offsetAfter === undefined) {
      return { line: value, bounds: { toOutputFrame: outputFrame } };
    }
    return {
      line: gapPassed ? value : { ...value, outputOffset: offsetAfter },
      bounds: { fromOutputFrame: outputFrame },
    };
  };

  const readFrameIndex = () => {
    const { line, bounds } = hear();
    return presenter.present(line, holdAtStop(readEpochMs()), bounds);
  };

  return {
    connect: (port) => {
      connected?.close();
      connected = port;
      told = false;
      toldCommand = 0;
      stop = undefined;
      gap = undefined;
      playheadChannel.inbound(port).bindHandlers({
        publish: (message) => {
          observe?.(message);
          toldCommand = message.command;
          if (message.revision >= value.revision) {
            value = message;
            told = true;
            gapPassed ||= gap !== undefined && isToldAfter(value, gap);
          }
        },
      });
    },
    awaitStop: (next) => {
      stop = next;
    },
    followGap: (next) => {
      gap = next;
      gapPassed = isToldAfter(value, next);
    },
    read: () => value,
    readFrameIndex,
    readShownFrameIndex: () => readFrameIndex() + (told ? lead : 0),
    readFrameIndexAt: (epochMs) => {
      const { line, bounds } = hear();
      return extrapolatePlayhead(line, holdAtStop(epochMs), sampleRate, bounds);
    },
    writeFrameIndex: (frameIndex, revision) => {
      if (told && revision === value.revision) {
        return;
      }
      value = createHeldPlayheadValue(frameIndex, revision);
      told = false;
    },
    lead: (frames) => {
      lead = frames;
    },
  };
};
