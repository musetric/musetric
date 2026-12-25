import { useEngineStore } from './useEngineStore.js';

export const usePictureLost = (): boolean =>
  useEngineStore((state) => state.statuses.spectrogram === 'lost');
