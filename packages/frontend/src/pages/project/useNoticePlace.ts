import { type EngineState, isLoopFixed } from '@musetric/engine';
import { useEngineStore } from '../../engine/useEngineStore.js';

export const loopTriesAnchor = '--loop-tries';
export const loopBarAnchor = '--loop-bar';

const pageTop = 'max(8px, env(safe-area-inset-top))';
const barLeft = `anchor(${loopBarAnchor} left)`;
const barRight = `anchor(${loopBarAnchor} right)`;
const overBar = `calc(anchor(${loopBarAnchor} top) + 8px)`;

const onTop = {
  top: {
    xs: pageTop,
    sm: 'max(44px, env(safe-area-inset-top))',
  },
};

const byTries = {
  ...onTop,
  '@supports (position-try-fallbacks: --over-tries)': {
    '&&': {
      positionAnchor: loopTriesAnchor,
      positionTryFallbacks: '--over-tries, --right-of-tries, --left-of-tries',
      inset: `calc(anchor(bottom) + 8px) ${barRight} ${overBar} anchor(left)`,
      placeSelf: 'start',
      maxWidth: 480,
      transform: 'none',
    },
  },
  '@position-try --over-tries': {
    inset: `env(safe-area-inset-top) ${barRight} calc(anchor(top) + 8px) anchor(left)`,
    placeSelf: 'end start',
  },
  '@position-try --right-of-tries': {
    inset: `${pageTop} ${barRight} ${overBar} calc(anchor(right) + 8px)`,
  },
  '@position-try --left-of-tries': {
    inset: `${pageTop} calc(anchor(left) + 8px) ${overBar} ${barLeft}`,
  },
};

export const areTriesShown = (state: EngineState): boolean =>
  state.range !== undefined && isLoopFixed(state);

export const useNoticePlace = () =>
  useEngineStore(areTriesShown) ? byTries : onTop;
