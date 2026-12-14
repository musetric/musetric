import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type OutputDelay } from './outputDelay.js';
import { type Playhead, type SoundGap } from './playhead.cross.js';

export type OutputGap = {
  follow: () => void;
};

export type CreateOutputGapOptions = {
  outputClock: EngineOutputClock;
  outputDelay: OutputDelay;
  playhead: Playhead;
  sampleRate: number;
  onSoundGap: (gap: SoundGap) => void;
};

export const createOutputGap = (options: CreateOutputGapOptions): OutputGap => {
  const { outputClock, outputDelay, playhead, sampleRate } = options;
  let standing: SoundGap | undefined = undefined;

  const tell = (gap: SoundGap) => {
    playhead.followGap(gap);
    options.onSoundGap(gap);
  };

  return {
    follow: () => {
      const standsAt = outputClock.readStand();
      const offset = outputDelay.readOffset();
      if (offset === undefined) {
        return;
      }
      if (standsAt === undefined) {
        if (standing) {
          tell({ ...standing, offsetAfter: offset });
          standing = undefined;
        }
        return;
      }
      if (!standing) {
        standing = {
          outputFrame: standsAt * sampleRate,
          offsetBefore: offset,
        };
        tell(standing);
      }
    },
  };
};
