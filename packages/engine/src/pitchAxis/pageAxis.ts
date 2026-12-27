import { getSpanMiddle, type PitchSpan } from '@musetric/spectrogram';
import { createAnimationFrameLoop } from '@musetric/utils/cross/animationFrameLoop';
import { readEpochMs } from '../common/epochTime.cross.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EnginePosition } from '../player/position.js';
import { isPlaying } from '../state.js';
import {
  createPitchAxisReader,
  createPitchGlide,
  type FrequencyRange,
  type PitchAxis,
  readPitchPlace,
  toFrequencyRange,
} from './axis.cross.js';
import { getPitchAxis, type PitchAxisState } from './spans.js';

const readInputs = (state: PitchAxisState) => [
  state.spectrogramView,
  state.notesCourse,
  state.spectrumSpan,
  state.chosenSpectrumSpan,
  state.asideSpan,
  state.pitchGlide,
  state.notesZoom,
  state.notesMostSize,
  state.transposeSemitones,
  state.voiceOctave,
  state.range === undefined,
];

const createAxisSelector = () => {
  let inputs: unknown[] = [];
  let axis: PitchAxis | undefined = undefined;
  return (state: PitchAxisState): PitchAxis => {
    const next = readInputs(state);
    if (!axis || next.some((input, index) => input !== inputs[index])) {
      axis = getPitchAxis(state);
      inputs = next;
    }
    return axis;
  };
};

type Unsubscribe = () => void;

export type EnginePitchAxis = {
  read: () => FrequencyRange;
  readStoredSpan: () => PitchSpan;
  readAsideSemitones: () => number;
  subscribe: (listener: () => void) => Unsubscribe;
  readAxis: () => PitchAxis;
  subscribeAxis: (listener: (axis: PitchAxis) => void) => Unsubscribe;
  readSeconds: () => number;
  isGliding: () => boolean;
  glideTo: (
    choose: (state: EngineStoreState) => void,
    durationMs: number,
  ) => void;
};

export type CreateEnginePitchAxisOptions = {
  store: Store<EngineStoreState>;
  position: EnginePosition;
  sampleRate: number;
};

export const createEnginePitchAxis = (
  options: CreateEnginePitchAxisOptions,
): EnginePitchAxis => {
  const { store, position, sampleRate } = options;
  const selectAxis = createAxisSelector();
  const reader = createPitchAxisReader(selectAxis(store.get()));
  const listeners = new Set<() => void>();
  let told: PitchSpan | undefined = undefined;

  const readSeconds = () => position.read() / sampleRate;
  const readMoment = () => ({
    seconds: readSeconds(),
    epochMs: readEpochMs(),
    playing: isPlaying(store.get()),
  });
  const readHome = (state: EngineStoreState) =>
    readPitchPlace(
      getPitchAxis({ ...state, asideSpan: undefined }),
      state.voiceOpening,
      readMoment(),
    );

  const tell = () => {
    if (listeners.size === 0) return;
    const span = reader.read(readMoment());
    if (told && span.low === told.low && span.high === told.high) return;
    told = span;
    for (const listener of listeners) {
      listener();
    }
  };
  const glideLoop = createAnimationFrameLoop(() => {
    tell();
    return listeners.size > 0 && reader.isMoving(readEpochMs());
  });
  const follow = () => {
    tell();
    if (reader.isMoving(readEpochMs())) {
      glideLoop.start();
    }
  };

  store.subscribe(selectAxis, (axis) => {
    reader.setAxis(axis);
    follow();
  });
  store.subscribe(
    (state) => state.voiceOpening,
    (opening) => {
      reader.setOpening(opening);
      follow();
    },
  );
  position.subscribe(follow);

  return {
    read: () => toFrequencyRange(reader.read(readMoment())),
    readStoredSpan: () => reader.readStored(readMoment()),
    readAsideSemitones: () => {
      const state = store.get();
      return state.asideSpan
        ? getSpanMiddle(state.asideSpan) - getSpanMiddle(readHome(state))
        : 0;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    readAxis: () => selectAxis(store.get()),
    subscribeAxis: (listener) => store.subscribe(selectAxis, listener),
    readSeconds,
    isGliding: () => reader.isGliding(readEpochMs()),
    glideTo: (choose, durationMs) => {
      const shown = reader.readStored(readMoment());
      store.update((state) => {
        choose(state);
        state.asideSpan = undefined;
        state.pitchGlide = createPitchGlide(shown, readHome(state), {
          startedAt: readEpochMs(),
          durationMs,
        });
      });
    },
  };
};
