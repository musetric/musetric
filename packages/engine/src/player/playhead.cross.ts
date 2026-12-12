import {
  createHeldPlayheadValue,
  createPlayheadPresenter,
  extrapolatePlayhead,
  type PlayheadValue,
} from '@musetric/transport';
import { type PlayerPort, playheadChannel } from './protocol.cross.js';

export const readEpochMs = (): number =>
  performance.timeOrigin + performance.now();

export type SentStop = {
  command: number;
  soundingUntilMs: number;
};

export type Playhead = {
  connect: (port: PlayerPort) => void;
  awaitStop: (stop: SentStop) => void;
  read: () => PlayheadValue;
  readFrameIndex: () => number;
  readFrameIndexAt: (epochMs: number) => number;
  writeFrameIndex: (frameIndex: number, revision: number) => void;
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
  const presenter = createPlayheadPresenter(sampleRate);

  const holdAtStop = (epochMs: number) =>
    stop && toldCommand < stop.command
      ? Math.min(epochMs, stop.soundingUntilMs)
      : epochMs;

  return {
    connect: (port) => {
      connected?.close();
      connected = port;
      told = false;
      toldCommand = 0;
      stop = undefined;
      playheadChannel.inbound(port).bindHandlers({
        publish: (message) => {
          observe?.(message);
          toldCommand = message.command;
          if (message.revision >= value.revision) {
            value = message;
            told = true;
          }
        },
      });
    },
    awaitStop: (next) => {
      stop = next;
    },
    read: () => value,
    readFrameIndex: () => presenter.present(value, holdAtStop(readEpochMs())),
    readFrameIndexAt: (epochMs) =>
      extrapolatePlayhead(value, holdAtStop(epochMs), sampleRate),
    writeFrameIndex: (frameIndex, revision) => {
      if (told && revision === value.revision) {
        return;
      }
      value = createHeldPlayheadValue(frameIndex, revision);
      told = false;
    },
  };
};
