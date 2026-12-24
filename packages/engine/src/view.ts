import {
  type SpectrogramColors,
  type SpectrogramExpandedLane,
} from '@musetric/spectrogram';
import { type Store } from './common/store.js';
import { type EngineStoreState } from './ownState.js';
import {
  type EngineViewWindow,
  type FrequencyRange,
  getFrequencyRange,
  type SpectrogramViewMode,
  toStoredFrequencyRange,
} from './state.js';

export type EngineView = {
  setColors: (colors: SpectrogramColors) => void;
  setSpectrogramView: (spectrogramView: SpectrogramViewMode) => void;
  setExpandedSpectrumLane: (lane: SpectrogramExpandedLane) => void;
  setViewWindow: (viewWindow: EngineViewWindow | undefined) => void;
  chooseFrequencyRange: (range: FrequencyRange) => void;
  moveFrequencyRange: (range: FrequencyRange) => void;
  setAsideSemitones: (asideSemitones: number) => void;
  setFrequencyRanges: (
    ranges: Record<SpectrogramViewMode, FrequencyRange>,
  ) => void;
  setLeadSpectrogramGainDb: (leadSpectrogramGainDb: number) => void;
};

export const createEngineView = (
  store: Store<EngineStoreState>,
): EngineView => ({
  setColors: (colors) => {
    store.update((state) => {
      state.colors = colors;
    });
  },
  setSpectrogramView: (spectrogramView) => {
    store.update((state) => {
      state.spectrogramView = spectrogramView;
      state.asideSemitones = 0;
    });
  },
  setExpandedSpectrumLane: (lane) => {
    store.update((state) => {
      state.expandedSpectrumLane = lane;
    });
  },
  setViewWindow: (viewWindow) => {
    store.update((state) => {
      state.viewWindow = viewWindow;
    });
  },
  chooseFrequencyRange: (range) => {
    store.update((state) => {
      state.chosenFrequencyRanges[state.spectrogramView] =
        toStoredFrequencyRange(state, range);
      state.asideSemitones = 0;
    });
  },
  moveFrequencyRange: (range) => {
    store.update((state) => {
      if (
        state.spectrogramView === 'spectrum' &&
        state.chosenFrequencyRanges.spectrum
      ) {
        state.chosenFrequencyRanges.spectrum = toStoredFrequencyRange(
          state,
          range,
        );
        return;
      }
      const own = getFrequencyRange({ ...state, asideSemitones: 0 });
      state.asideSemitones =
        12 * Math.log2(range.minFrequency / own.minFrequency);
    });
  },
  setAsideSemitones: (asideSemitones) => {
    store.update((state) => {
      state.asideSemitones = asideSemitones;
    });
  },
  setFrequencyRanges: (ranges) => {
    store.update((state) => {
      state.frequencyRanges = ranges;
    });
  },
  setLeadSpectrogramGainDb: (leadSpectrogramGainDb) => {
    store.update((state) => {
      state.leadSpectrogramGainDb = leadSpectrogramGainDb;
    });
  },
});
