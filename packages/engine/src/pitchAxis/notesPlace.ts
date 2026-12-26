import {
  createPitchPlanner,
  getSpanMiddle,
  getSpanSize,
  getThinnestSize,
  getUsualSize,
  type PitchCourse,
  type PitchPlanner,
  type PitchPlanStart,
  type PitchSpan,
  readPitchCourse,
  type SongStretch,
  toPitchSpan,
  toStillCourse,
} from '@musetric/spectrogram';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EnginePosition } from '../player/position.js';
import { type EnginePitchAxis } from './pageAxis.js';
import {
  defaultNotesSpan,
  isChoiceNearUsual,
  notesLeastSemitones,
  notesMostSemitones,
} from './spans.js';

const askedMs = 500;
const aloneMs = 1000;
const rangeSettleMs = 150;
const jumpAheadSeconds = 0.6;
const jumpBackSeconds = 0.05;

export type NotesPlace = {
  setLine: (line: readonly number[] | undefined) => void;
  setHeight: (height: number) => void;
  hold: (span: PitchSpan) => void;
  settle: () => void;
  chooseUsual: (durationMs: number) => void;
};

export type CreateNotesPlaceOptions = {
  store: Store<EngineStoreState>;
  position: EnginePosition;
  sampleRate: number;
  pitchAxis: EnginePitchAxis;
};

export const createNotesPlace = (
  options: CreateNotesPlaceOptions,
): NotesPlace => {
  const { store, position, sampleRate, pitchAxis } = options;
  let planner: PitchPlanner | undefined = undefined;
  let height = 0;
  let start: PitchPlanStart | undefined = undefined;
  let lastSeconds = 0;
  let held = false;
  let rangeTimer: ReturnType<typeof setTimeout> | undefined = undefined;

  const getLoop = (): SongStretch | undefined => {
    const { range } = store.get();
    return (
      range && {
        from: range.fromFrame / sampleRate,
        to: range.toFrame / sampleRate,
      }
    );
  };

  const getChosenSize = (usualSize: number, zoom: number): number =>
    Math.min(
      Math.max(notesMostSemitones, usualSize),
      Math.max(notesLeastSemitones, usualSize / zoom),
    );

  const keepPlace = (size: number): PitchCourse => {
    const { low, high } = defaultNotesSpan;
    const shown = readPitchCourse(
      store.get().notesCourse,
      pitchAxis.readSeconds(),
    );
    const center = Math.min(
      high - size / 2,
      Math.max(low + size / 2, getSpanMiddle(shown)),
    );
    return toStillCourse(toPitchSpan(center, size));
  };

  const getMostSize = (usualSize: number): number =>
    planner ? Math.max(usualSize, getThinnestSize(height)) : usualSize;

  const planCourse = (usualSize: number, zoom?: number): PitchCourse => {
    if (!planner) {
      return zoom === undefined
        ? toStillCourse(defaultNotesSpan)
        : keepPlace(getChosenSize(usualSize, zoom));
    }
    const loop = getLoop();
    if (zoom === undefined) {
      const usual = {
        size: usualSize,
        mostSize: getMostSize(usualSize),
        stretch: loop,
      };
      const still = planner.planStill(
        loop ? usual : { ...usual, mostSize: usualSize },
      );
      return still ?? planner.plan(usual);
    }
    const size = getChosenSize(usualSize, zoom);
    return planner.plan({
      size,
      mostSize: size,
      stretch: loop,
      start,
      nearestFirst: true,
    });
  };

  const planInto = (state: EngineStoreState) => {
    const usualSize = planner
      ? getUsualSize(height, planner.wholeSize)
      : getSpanSize(defaultNotesSpan);
    held = false;
    state.notesUsualSize = usualSize;
    state.notesMostSize = getMostSize(usualSize);
    state.notesCourse = planCourse(usualSize, state.notesZoom);
  };
  const isReady = () => planner === undefined || height > 0;

  const planAtOnce = () => {
    if (isReady()) {
      store.update(planInto);
    }
  };
  const planInGlide = (durationMs: number) => {
    if (!isReady()) return;
    if (store.get().spectrogramView === 'notes' && !store.get().asideSpan) {
      pitchAxis.glideTo(planInto, durationMs);
    } else {
      planAtOnce();
    }
  };

  const followPosition = () => {
    const seconds = pitchAxis.readSeconds();
    const ahead = seconds - lastSeconds;
    lastSeconds = seconds;
    if (!start) return;
    const far = Math.abs(ahead) > jumpAheadSeconds;
    if (far || ahead < -jumpBackSeconds || seconds < start.seconds) {
      start = undefined;
      if (far) {
        planAtOnce();
      } else {
        planInGlide(askedMs);
      }
    }
  };
  position.subscribe(followPosition);

  const stopRangeTimer = () => {
    clearTimeout(rangeTimer);
    rangeTimer = undefined;
  };

  store.subscribe(
    (state) => state.range,
    () => {
      stopRangeTimer();
      rangeTimer = setTimeout(() => {
        stopRangeTimer();
        start = undefined;
        planInGlide(askedMs);
      }, rangeSettleMs);
    },
  );

  const glideToZoom = (zoom: number | undefined, durationMs: number) => {
    pitchAxis.glideTo((state) => {
      state.notesZoom = zoom;
      planInto(state);
    }, durationMs);
  };
  const chooseUsual = (durationMs: number) => {
    start = undefined;
    glideToZoom(undefined, durationMs);
  };

  return {
    setLine: (line) => {
      planner = line && createPitchPlanner(line);
      start = undefined;
      planAtOnce();
    },
    setHeight: (next) => {
      if (next === height || next <= 0) return;
      height = next;
      const glidesSoon = rangeTimer && !store.get().asideSpan;
      if (!isReady() || glidesSoon) return;
      store.update((state) => {
        planInto(state);
        const { asideSpan, notesCourse, spectrogramView } = state;
        if (asideSpan && spectrogramView === 'notes') {
          const place = readPitchCourse(notesCourse, pitchAxis.readSeconds());
          state.asideSpan = toPitchSpan(
            getSpanMiddle(asideSpan),
            getSpanSize(place),
          );
        }
      });
    },
    hold: (span) => {
      stopRangeTimer();
      start = undefined;
      held = true;
      store.update((state) => {
        state.notesCourse = toStillCourse(span);
        state.notesZoom = state.notesUsualSize / getSpanSize(span);
        state.asideSpan = undefined;
        state.pitchGlide = undefined;
      });
    },
    settle: () => {
      if (!held) return;
      const { notesZoom } = store.get();
      if (isChoiceNearUsual(store.get())) {
        chooseUsual(aloneMs);
        return;
      }
      start = {
        seconds: pitchAxis.readSeconds(),
        center: getSpanMiddle(pitchAxis.readStoredSpan()),
      };
      glideToZoom(notesZoom, askedMs);
    },
    chooseUsual,
  };
};
