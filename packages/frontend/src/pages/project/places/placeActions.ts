import { enterPlaces, type PlaceWalk, stepPlaces } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { goToLoop, isLoopAvailable } from '../loop/loopActions.js';
import { getLoopOfPlace } from '../loop/loopRange.js';

const goToPlace = (walk: PlaceWalk | undefined) => {
  const state = engine.store.get();
  if (!walk || !isLoopAvailable(state)) {
    return;
  }
  const { sampleRate } = engine.opened;
  const place = walk.visited[walk.at];
  goToLoop(getLoopOfPlace(place, { ...state, sampleRate }), walk);
};

export const openPlaces = () => {
  goToPlace(enterPlaces(engine.store.get()));
};

export const stepToPlace = (step: 1 | -1) => {
  goToPlace(stepPlaces(engine.store.get(), step));
};
