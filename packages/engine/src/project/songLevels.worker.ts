import { type HearPage, type SongStretch } from './sungPages.worker.js';

type SongLevels = {
  add: HearPage;
  read: () => Float32Array<ArrayBuffer>;
};

export const createSongLevels = (
  stretch: SongStretch,
  stepFrames: number,
): SongLevels => {
  const { startFrame, endFrame } = stretch;
  const count = Math.ceil((endFrame - startFrame) / stepFrames);
  const energy = new Float64Array(count);
  return {
    add: (songFrame, tempo, samples) => {
      for (let index = 0; index < samples.length; index += 1) {
        const frame = songFrame + index * tempo - startFrame;
        if (frame >= 0 && frame < endFrame - startFrame) {
          energy[Math.floor(frame / stepFrames)] +=
            samples[index] * samples[index] * tempo;
        }
      }
    },
    read: () => {
      const levels = Float32Array.from(energy, Math.sqrt);
      const loudest = Math.max(...levels) || 1;
      return levels.map((level) => level / loudest);
    },
  };
};
