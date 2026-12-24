import { isWebKit } from '../common/webKit.js';

export type SecondPicture = {
  ask: () => void;
};

export const createSecondPicture = (redraw: () => void): SecondPicture => {
  const losesFirstPicture = isWebKit();
  let frame = 0;

  return {
    ask: () => {
      if (!losesFirstPicture) {
        return;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(redraw);
      });
    },
  };
};
