import {
  type PitchSpan,
  type SpectrogramColors,
  type SpectrogramExpandedLane,
} from '@musetric/spectrogram';
import { type Store } from './common/store.js';
import { type EngineStoreState } from './ownState.js';
import {
  type FrequencyRange,
  fromFrequencyRange,
  type SungPitch,
} from './pitchAxis/axis.cross.js';
import { createNotesPlace } from './pitchAxis/notesPlace.js';
import {
  createEnginePitchAxis,
  type EnginePitchAxis,
} from './pitchAxis/pageAxis.js';
import { createSingerVoice } from './pitchAxis/singerVoice.js';
import {
  defaultSpectrumSpan,
  getSpectrumPartSpan,
  isChoiceNearUsual,
  type SpectrumPart,
  toStoredSpan,
} from './pitchAxis/spans.js';
import { type EnginePosition } from './player/position.js';
import {
  type EngineState,
  type EngineViewWindow,
  type SpectrogramViewMode,
} from './state.js';

const aloneMs = 1000;
const askedMs = 500;

export type LeadVoice = {
  line: readonly number[];
  spectrumRange?: FrequencyRange;
};

export type PitchZoom = Pick<EngineState, 'notesZoom' | 'chosenSpectrumSpan'>;

export type EngineView = {
  pitchAxis: EnginePitchAxis;
  setPictureHeight: (height: number) => void;
  hearSinger: (sung: SungPitch) => void;
  setColors: (colors: SpectrogramColors) => void;
  setSpectrogramView: (spectrogramView: SpectrogramViewMode) => void;
  setExpandedSpectrumLane: (lane: SpectrogramExpandedLane) => void;
  setViewWindow: (viewWindow: EngineViewWindow | undefined) => void;
  chooseFrequencyRange: (range: FrequencyRange) => void;
  settleFrequencyRange: () => void;
  chooseSpectrumPart: (part: SpectrumPart) => void;
  chooseUsualFrequencyRange: () => void;
  moveFrequencyRange: (range: FrequencyRange) => void;
  openZoomed: (zoom: PitchZoom) => void;
  glideFromAside: (by: 'press' | 'itself') => void;
  catchFrequencyGlide: () => void;
  endAside: () => void;
  setLeadVoice: (leadVoice: LeadVoice | undefined) => void;
  readLeadLine: () => readonly number[];
  setLeadSpectrogramGainDb: (leadSpectrogramGainDb: number) => void;
};

export type CreateEngineViewOptions = {
  store: Store<EngineStoreState>;
  position: EnginePosition;
  sampleRate: number;
};

export const createEngineView = (
  options: CreateEngineViewOptions,
): EngineView => {
  const { store } = options;
  const pitchAxis = createEnginePitchAxis(options);
  const notesPlace = createNotesPlace({ ...options, pitchAxis });
  const singerVoice = createSingerVoice({ store, pitchAxis });
  let leadLine: readonly number[] = [];

  const endAside = (state: EngineStoreState) => {
    state.asideSpan = undefined;
    state.pitchGlide = undefined;
  };

  const holdSpectrumSpan = (span: PitchSpan) => {
    store.update((state) => {
      state.chosenSpectrumSpan = span;
      endAside(state);
    });
  };

  const isNotes = () => store.get().spectrogramView === 'notes';

  const chooseUsual = (durationMs: number) => {
    if (isNotes()) {
      notesPlace.chooseUsual(durationMs);
      return;
    }
    pitchAxis.glideTo((state) => {
      state.chosenSpectrumSpan = undefined;
    }, durationMs);
  };

  return {
    pitchAxis,
    setPictureHeight: notesPlace.setHeight,
    hearSinger: singerVoice.hear,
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
      const span = toStoredSpan(store.get(), range);
      if (isNotes()) {
        notesPlace.hold(span);
      } else {
        holdSpectrumSpan(span);
      }
    },
    settleFrequencyRange: () => {
      if (isNotes()) {
        notesPlace.settle();
      } else if (isChoiceNearUsual(store.get())) {
        chooseUsual(aloneMs);
      }
    },
    chooseSpectrumPart: (part) => {
      pitchAxis.glideTo((state) => {
        state.chosenSpectrumSpan =
          part === 'whole'
            ? undefined
            : getSpectrumPartSpan(state.spectrumSpan, part);
      }, askedMs);
    },
    chooseUsualFrequencyRange: () => {
      chooseUsual(askedMs);
    },
    moveFrequencyRange: (range) => {
      const span = toStoredSpan(store.get(), range);
      if (!isNotes() && store.get().chosenSpectrumSpan) {
        holdSpectrumSpan(span);
        return;
      }
      store.update((state) => {
        endAside(state);
        state.asideSpan = span;
      });
    },
    openZoomed: (zoom) => {
      store.update((state) => {
        state.notesZoom = zoom.notesZoom;
        state.chosenSpectrumSpan = zoom.chosenSpectrumSpan;
      });
    },
    glideFromAside: (by) => {
      if (store.get().asideSpan) {
        pitchAxis.glideTo(() => undefined, by === 'press' ? askedMs : aloneMs);
      }
    },
    catchFrequencyGlide: () => {
      if (!pitchAxis.isGliding()) return;
      const span = pitchAxis.readStoredSpan();
      store.update((state) => {
        endAside(state);
        state.asideSpan = span;
      });
    },
    endAside: () => {
      store.update(endAside);
    },
    setLeadVoice: (leadVoice) => {
      store.update((state) => {
        state.spectrumSpan = leadVoice?.spectrumRange
          ? fromFrequencyRange(leadVoice.spectrumRange)
          : defaultSpectrumSpan;
      });
      notesPlace.setLine(leadVoice?.line);
      leadLine = leadVoice?.line ?? [];
    },
    readLeadLine: () => leadLine,
    setLeadSpectrogramGainDb: (leadSpectrogramGainDb) => {
      store.update((state) => {
        state.leadSpectrogramGainDb = leadSpectrogramGainDb;
      });
    },
  };
};
