import { type api } from '@musetric/api';
import {
  clampToSong,
  type EngineRange,
  type EngineState,
  type EngineViewWindow,
  isPlaying,
  isRecording,
  type Place,
} from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { isLoopAvailable, moveLoop } from '../loop/loopActions.js';
import { getLoopOfLine } from '../loop/loopRange.js';
import { loopView } from '../loop/loopView.js';
import { useProjectStore } from '../store.js';
import { isCardBeside } from './cardBeside.js';

const airSeconds = 0.2;
const leastViewSeconds = 3.5;
const viewShare = 1.4;
const besideCardShare = 0.6;

const getPlaceWindow = (place: Place): EngineViewWindow => {
  const { sampleRate } = engine.opened;
  const seconds = Math.max(
    leastViewSeconds,
    viewShare * (place.end - place.start),
  );
  const middle = (place.start + place.end) / 2;
  const pictureShare = isCardBeside() ? besideCardShare : 1;
  return {
    startFrame: Math.round((middle - seconds / 2) * sampleRate),
    frameCount: Math.round((seconds / pictureShare) * sampleRate),
  };
};

export const showOpenedPlace = (onShown?: () => void): void => {
  const { openedPlace } = useProjectStore.getState();
  if (openedPlace) {
    loopView.show(getPlaceWindow(openedPlace), onShown);
  }
};

const getPlaceRange = (place: Place): EngineRange => {
  const { frameCount } = engine.store.get();
  const toFrame = (seconds: number) =>
    clampToSong(Math.round(seconds * engine.opened.sampleRate), frameCount);
  return {
    fromFrame: toFrame(place.start - airSeconds),
    toFrame: toFrame(place.end + airSeconds),
  };
};

const isListening = (): boolean => engine.store.get().solo !== undefined;

export const listenToPlace = (): void => {
  const { openedPlace } = useProjectStore.getState();
  if (openedPlace) {
    void engine.player.playSolo(getPlaceRange(openedPlace), [
      ['lead'],
      ['recording'],
    ]);
  }
};

const canOpenPlace = (state: EngineState, place: Place): boolean =>
  !isRecording(state) &&
  state.range === undefined &&
  state.places?.includes(place) === true;

export const openPlace = async (place: Place): Promise<void> => {
  const listening = isListening();
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  if (!canOpenPlace(engine.store.get(), place)) {
    return;
  }
  const { setOpenedPlace, setPlacesChange } = useProjectStore.getState();
  setPlacesChange(undefined);
  setOpenedPlace(place);
  showOpenedPlace(listening ? listenToPlace : undefined);
  engine.player.seek(getPlaceRange(place).fromFrame, 'place');
};

export const stepPlace = (steps: number): void => {
  const { places = [] } = engine.store.get();
  const { openedPlace } = useProjectStore.getState();
  if (!openedPlace) {
    return;
  }
  const index = places.indexOf(openedPlace) + steps;
  const next = places.at(index % places.length);
  if (next) {
    void openPlace(next);
  }
};

export const closePlace = (): void => {
  const { openedPlace, setOpenedPlace } = useProjectStore.getState();
  if (!openedPlace) {
    return;
  }
  setOpenedPlace(undefined);
  if (isListening()) {
    void engine.player.stop();
  }
  if (engine.store.get().range === undefined) {
    loopView.leave();
  }
};

export const singPlaceAgain = async (
  place: Place,
  subtitle: readonly api.subtitle.Segment[],
): Promise<void> => {
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  const state = engine.store.get();
  const { openedPlace, setLoopedPlace } = useProjectStore.getState();
  if (openedPlace !== place || !isLoopAvailable(state)) {
    return;
  }
  const { sampleRate } = engine.opened;
  moveLoop(
    getLoopOfLine(subtitle, place.phraseIndex, { ...state, sampleRate }),
  );
  setLoopedPlace(place);
};
