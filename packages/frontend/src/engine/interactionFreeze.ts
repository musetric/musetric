import { type EngineSeekOrigin } from '@musetric/engine';
import { engine } from './engine.js';

type EngineHold = ReturnType<typeof engine.player.hold>;

export type InteractionFreeze = {
  freeze: () => boolean;
  glide: (end: number | undefined) => void;
  release: () => void;
};

export const createInteractionFreeze = (
  origin: EngineSeekOrigin,
): InteractionFreeze => {
  let hold: EngineHold | undefined = undefined;
  return {
    freeze: () => {
      if (hold) return false;
      hold = engine.player.hold(origin);
      return true;
    },
    glide: (end) => {
      hold?.glide(end);
    },
    release: () => {
      hold?.release();
      hold = undefined;
    },
  };
};
