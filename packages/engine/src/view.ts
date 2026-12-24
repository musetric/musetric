import {
  type SpectrogramColors,
  type SpectrogramExpandedLane,
} from '@musetric/spectrogram';
import { type Store } from './common/store.js';
import {
  createFrequencyGlide,
  getPlaceFrequencyRange,
  getShownFrequencyRange,
  getSpectrumPartRange,
  isChoiceNearUsual,
  type SpectrumPart,
  toStoredFrequencyRange,
} from './frequencyRange.js';
import { type EngineStoreState } from './ownState.js';
import {
  type EngineViewWindow,
  type FrequencyRange,
  type SpectrogramViewMode,
} from './state.js';

const aloneMs = 1000;
const askedMs = 500;

export type EngineView = {
  setColors: (colors: SpectrogramColors) => void;
  setSpectrogramView: (spectrogramView: SpectrogramViewMode) => void;
  setExpandedSpectrumLane: (lane: SpectrogramExpandedLane) => void;
  setViewWindow: (viewWindow: EngineViewWindow | undefined) => void;
  chooseFrequencyRange: (range: FrequencyRange) => void;
  settleFrequencyRange: () => void;
  chooseSpectrumPart: (part: SpectrumPart) => void;
  chooseUsualFrequencyRange: () => void;
  moveFrequencyRange: (range: FrequencyRange) => void;
  glideFromAside: (by: 'press' | 'itself') => void;
  catchFrequencyGlide: () => void;
  endAside: () => void;
  setFrequencyRanges: (
    ranges: Record<SpectrogramViewMode, FrequencyRange>,
  ) => void;
  setLeadSpectrogramGainDb: (leadSpectrogramGainDb: number) => void;
};

export const createEngineView = (
  store: Store<EngineStoreState>,
): EngineView => {
  let glideFrame: number | undefined = undefined;

  const runGlide = (durationMs: number) => {
    if (glideFrame !== undefined) {
      cancelAnimationFrame(glideFrame);
    }
    const startedAt = performance.now();
    const step = (now: number) => {
      glideFrame = undefined;
      if (!store.get().frequencyGlide) return;
      const progress = Math.min(1, Math.max(0, now - startedAt) / durationMs);
      store.update((state) => {
        if (progress === 1 || !state.frequencyGlide) {
          state.frequencyGlide = undefined;
          return;
        }
        state.frequencyGlide.left = 0.5 + 0.5 * Math.cos(Math.PI * progress);
      });
      if (progress < 1) {
        glideFrame = requestAnimationFrame(step);
      }
    };
    glideFrame = requestAnimationFrame(step);
  };

  const glideTo = (
    choose: (state: EngineStoreState) => void,
    durationMs: number,
  ) => {
    store.update((state) => {
      const shown = getShownFrequencyRange(state);
      choose(state);
      state.asideFrequencyRange = undefined;
      state.frequencyGlide = createFrequencyGlide(
        shown,
        getPlaceFrequencyRange(state),
      );
    });
    runGlide(durationMs);
  };

  const dropChoice = (state: EngineStoreState) => {
    state.chosenFrequencyRanges[state.spectrogramView] = undefined;
  };

  const endAside = (state: EngineStoreState) => {
    state.asideFrequencyRange = undefined;
    state.frequencyGlide = undefined;
  };

  return {
    setColors: (colors) => {
      store.update((state) => {
        state.colors = colors;
      });
    },
    setSpectrogramView: (spectrogramView) => {
      store.update((state) => {
        state.spectrogramView = spectrogramView;
        endAside(state);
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
        endAside(state);
      });
    },
    settleFrequencyRange: () => {
      if (isChoiceNearUsual(store.get())) {
        glideTo(dropChoice, aloneMs);
      }
    },
    chooseSpectrumPart: (part) => {
      glideTo((state) => {
        state.chosenFrequencyRanges.spectrum =
          part === 'whole'
            ? undefined
            : getSpectrumPartRange(state.frequencyRanges.spectrum, part);
      }, askedMs);
    },
    chooseUsualFrequencyRange: () => {
      glideTo(dropChoice, askedMs);
    },
    moveFrequencyRange: (range) => {
      store.update((state) => {
        const moved = toStoredFrequencyRange(state, range);
        endAside(state);
        if (
          state.spectrogramView === 'spectrum' &&
          state.chosenFrequencyRanges.spectrum
        ) {
          state.chosenFrequencyRanges.spectrum = moved;
          return;
        }
        state.asideFrequencyRange = moved;
      });
    },
    glideFromAside: (by) => {
      if (store.get().asideFrequencyRange) {
        glideTo(() => undefined, by === 'press' ? askedMs : aloneMs);
      }
    },
    catchFrequencyGlide: () => {
      store.update((state) => {
        if (!state.frequencyGlide) return;
        state.asideFrequencyRange = getShownFrequencyRange(state);
        state.frequencyGlide = undefined;
      });
    },
    endAside: () => {
      store.update(endAside);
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
  };
};
