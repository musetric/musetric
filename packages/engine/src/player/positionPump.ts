import { createAnimationFrameLoop } from '@musetric/utils/cross/animationFrameLoop';
import { type OutputGap } from './outputGap.js';
import { type Playhead } from './playhead.cross.js';
import { type EnginePositionWriter } from './position.js';

export type PositionPump = {
  start: () => void;
  stop: () => void;
};

export type CreatePositionPumpOptions = {
  playhead: Playhead;
  outputGap: OutputGap;
  position: EnginePositionWriter;
  isCurrentRevision: (revision: number) => boolean;
  isPlaying: () => boolean;
};

export const createPositionPump = (
  options: CreatePositionPumpOptions,
): PositionPump => {
  const { playhead, outputGap, position } = options;
  let pumpedFrameIndex = -1;

  const loop = createAnimationFrameLoop(() => {
    outputGap.follow();
    const value = playhead.read();
    const frameIndex = playhead.readFrameIndex();
    if (
      options.isCurrentRevision(value.revision) &&
      frameIndex !== pumpedFrameIndex
    ) {
      pumpedFrameIndex = frameIndex;
      position.write(frameIndex);
    }
    return options.isPlaying() || value.rate !== 0;
  });

  return {
    start: () => {
      pumpedFrameIndex = -1;
      loop.start();
    },
    stop: () => {
      loop.stop();
      outputGap.cancel();
    },
  };
};
