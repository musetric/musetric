import { type PictureFrames } from './pictureFrames.cross.js';

const tellMs = 1_000;
const none = { asked: 0, drawn: 0, moved: 0, slowestMs: 0 };

export type PictureFramesCount = {
  ask: () => void;
  follow: (drawing: Promise<boolean>, place: number) => Promise<boolean>;
};

export const createPictureFrames = (
  tell: (frames: PictureFrames) => void,
): PictureFramesCount => {
  let frames = none;
  let toldAt = 0;
  let drawnPlace: number | undefined = undefined;
  return {
    ask: () => {
      const now = performance.now();
      if (now - toldAt >= tellMs) {
        tell({ ...frames, spanMs: now - toldAt });
        frames = none;
        toldAt = now;
      }
      frames = { ...frames, asked: frames.asked + 1 };
    },
    follow: async (drawing, place) => {
      const startedAt = performance.now();
      const drawn = await drawing;
      const tookMs = performance.now() - startedAt;
      frames = {
        ...frames,
        drawn: frames.drawn + (drawn ? 1 : 0),
        moved: frames.moved + (drawn && place !== drawnPlace ? 1 : 0),
        slowestMs: Math.max(frames.slowestMs, tookMs),
      };
      if (drawn) {
        drawnPlace = place;
      }
      return drawn;
    },
  };
};
