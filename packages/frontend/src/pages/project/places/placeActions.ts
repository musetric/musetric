import {
  type EngineState,
  type EngineViewWindow,
  isPlaying,
  isRecording,
  type Place,
} from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { loopView } from '../loop/loopView.js';
import { useProjectStore } from '../store.js';
import { isCardBeside } from './cardBeside.js';

const leadInSeconds = 0.2;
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

export const showOpenedPlace = (): void => {
  const { openedPlace } = useProjectStore.getState();
  if (openedPlace) {
    loopView.show(getPlaceWindow(openedPlace));
  }
};

const canOpenPlace = (state: EngineState, place: Place): boolean =>
  !isRecording(state) &&
  state.range === undefined &&
  state.places?.includes(place) === true;

export const openPlace = async (place: Place): Promise<void> => {
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  if (!canOpenPlace(engine.store.get(), place)) {
    return;
  }
  const { setOpenedPlace, setPlacesChange } = useProjectStore.getState();
  setPlacesChange(undefined);
  setOpenedPlace(place);
  showOpenedPlace();
  engine.player.seek(
    Math.round((place.start - leadInSeconds) * engine.opened.sampleRate),
    'place',
  );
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
  if (engine.store.get().range === undefined) {
    loopView.leave();
  }
};
