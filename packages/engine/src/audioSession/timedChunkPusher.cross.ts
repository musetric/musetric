import {
  type HeardClock,
  type TimedMicrophoneChunk,
} from './protocol.cross.js';
import { createSoundGaps } from './soundGaps.es.js';

const warmupMs = 300;
const headroomMs = 150;
const maximumDeliveryMs = 400;

export type CapturedChunk = {
  startMs: number;
  frame?: number;
  sampleRate: number;
  samples: Float32Array;
};

type CreateChunkPusherOptions = {
  contextSampleRate: number;
  readClock: () => HeardClock | undefined;
  play: (chunk: TimedMicrophoneChunk) => void;
  now: () => number;
};

export const createChunkPusher = (options: CreateChunkPusherOptions) => {
  const { contextSampleRate, readClock, play, now } = options;
  const gaps = createSoundGaps();
  let frame = 0;
  let firstFrame: number | undefined = undefined;
  let warmupEndMs: number | undefined = undefined;
  let deliveryMs = 0;
  let roundTripFrameCount: number | undefined = undefined;

  const push = (chunk: CapturedChunk) => {
    const { startMs, sampleRate, samples } = chunk;
    const frameCount = samples.length;
    const durationMs = (frameCount / sampleRate) * 1000;
    warmupEndMs ??= startMs + warmupMs;
    if (roundTripFrameCount === undefined) {
      deliveryMs = Math.max(deliveryMs, now() - startMs);
    }
    if (chunk.frame !== undefined) {
      firstFrame ??= chunk.frame;
      frame = chunk.frame - firstFrame;
    } else {
      const gapMs = gaps.readGapMs(startMs, durationMs);
      frame += Math.round((gapMs * sampleRate) / 1000);
    }
    const clock = startMs >= warmupEndMs ? readClock() : undefined;
    if (clock) {
      roundTripFrameCount ??= Math.round(
        (clock.renderAhead +
          Math.min(deliveryMs + headroomMs, maximumDeliveryMs) / 1000) *
          contextSampleRate,
      );
      const heardTime = startMs / 1000 + clock.heardOffset;
      play({
        frame,
        at: heardTime * contextSampleRate + roundTripFrameCount,
        sampleRate,
        samples,
      });
    }
    frame += frameCount;
  };

  return { push, getRoundTripFrameCount: () => roundTripFrameCount };
};
