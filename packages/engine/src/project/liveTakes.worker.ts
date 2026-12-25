import { createLiveLoudness } from '../takeLoudness/liveLoudness.worker.js';
import { type HeardRun } from '../takeLoudness/protocol.cross.js';
import { type ProjectAudio } from './audio.worker.js';

const tellBlocks = 10;
const latestBlocks = 300;

export type LiveTakes = Pick<ProjectAudio, 'patchLiveTake'>;

export type CreateLiveTakesOptions = {
  audio: LiveTakes;
  sampleRate: number;
  onSung: (heard: HeardRun | undefined) => void;
};

export const createLiveTakes = (options: CreateLiveTakesOptions): LiveTakes => {
  const { audio, sampleRate, onSung } = options;
  const loudness = createLiveLoudness({
    sampleRate,
    tellBlocks,
    latestBlocks,
    onHeard: onSung,
  });
  let heard: { takeId: string; startFrame: number } | undefined = undefined;

  return {
    patchLiveTake: (chunk, take) => {
      audio.patchLiveTake(chunk, take);
      const { takeId } = take;
      const { startFrame } = chunk;
      if (heard?.takeId !== takeId || heard.startFrame !== startFrame) {
        heard = { takeId, startFrame };
        loudness.begin(take);
      }
      loudness.hear(chunk);
    },
  };
};
