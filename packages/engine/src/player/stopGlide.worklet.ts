import { type PlayheadValue } from '@musetric/transport';
import { type PlayheadPublisher } from './playhead.worklet.js';

export type StopGlide = {
  start: (
    line: PlayheadValue,
    soundEndFrame: number,
    stopOutputFrame: number,
  ) => number | undefined;
  advance: (outputFrame: number) => void;
  publishPlaying: (outputFrame: number) => void;
  seek: (frameIndex: number, revision: number) => void;
  clear: () => void;
  active: () => boolean;
};

type Glide = {
  line: PlayheadValue;
  moving: PlayheadValue;
  stopOutputFrame: number;
};

export const createStopGlide = (
  playhead: PlayheadPublisher,
  publishHeld: () => void,
  publishHeard: () => void,
): StopGlide => {
  let glide: Glide | undefined = undefined;

  const advance = (outputFrame: number, publishEnd: () => void) => {
    if (!glide) {
      return;
    }
    const { line, moving, stopOutputFrame } = glide;
    const heardOutputFrame = line.outputFrame + (outputFrame - stopOutputFrame);
    const frameIndex =
      line.frameIndex + (heardOutputFrame - line.outputFrame) * line.rate;
    if (frameIndex >= line.endFrame) {
      glide = undefined;
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the glide after Stop ends
      publishEnd();
      return;
    }
    moving.frameIndex = frameIndex;
    moving.outputFrame = heardOutputFrame;
    playhead.publish(moving);
  };

  return {
    start: (line, soundEndFrame, stopOutputFrame) => {
      const endFrame = Math.min(line.endFrame, soundEndFrame);
      if (line.rate <= 0 || endFrame <= line.frameIndex) {
        glide = undefined;
        return undefined;
      }
      glide = {
        line: { ...line, endFrame },
        moving: { ...line, endFrame },
        stopOutputFrame,
      };
      playhead.publishNow(glide.line);
      return endFrame;
    },
    advance: (outputFrame) => {
      advance(outputFrame, publishHeld);
    },
    publishPlaying: (outputFrame) => {
      if (glide) {
        advance(outputFrame, publishHeard);
        return;
      }
      publishHeard();
    },
    seek: (frameIndex, revision) => {
      if (
        glide?.line.endFrame !== frameIndex ||
        glide.line.revision !== revision
      ) {
        glide = undefined;
      }
    },
    clear: () => {
      glide = undefined;
    },
    active: () => glide !== undefined,
  };
};
