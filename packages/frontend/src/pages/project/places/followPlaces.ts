import {
  type EngineSeekEvent,
  getActiveRecording,
  isLoopFixed,
  isNothingToSingAgain,
  isPlaying,
  isRecording,
  isSamePlace,
  type Place,
} from '@musetric/engine';
import { subscribeSystemBack } from '../../../app/systemBack.js';
import { engine } from '../../../engine/engine.js';
import { subscribeForeignSeek } from '../../../engine/foreignSeek.js';
import { useProjectStore } from '../store.js';
import { subscribeCardBeside } from './cardBeside.js';
import { comparePlaces, nothingFound } from './comparePlaces.js';
import { closePlace, showOpenedPlace } from './placeActions.js';

const getActiveId = () => getActiveRecording(engine.store.get())?.id;

const followOpenedPlace = (places: readonly Place[] = []) => {
  const { openedPlace, setOpenedPlace } = useProjectStore.getState();
  if (!openedPlace) {
    return;
  }
  const same = places.find((place) => isSamePlace(place, openedPlace));
  if (same) {
    setOpenedPlace(same);
  } else {
    closePlace();
  }
};

const closeWhenLeft = (seek: EngineSeekEvent) => {
  const { viewWindow } = engine.store.get();
  const frame = seek.frameIndex - (viewWindow?.startFrame ?? 0);
  if (!viewWindow || frame < 0 || frame > viewWindow.frameCount) {
    closePlace();
  }
};

type SungOver = {
  before: readonly Place[];
  sought: boolean;
  recordingId?: number;
};

export const followPlaces = (): (() => void) => {
  let sungOver: SungOver | undefined = undefined;

  const unsubscribes = [
    engine.store.subscribe(isRecording, (recording) => {
      if (recording) {
        useProjectStore.getState().setPlacesChange(undefined);
        sungOver ??= {
          before: engine.store.get().places ?? [],
          sought: false,
        };
      } else if (sungOver) {
        sungOver.recordingId = getActiveId();
      }
    }),
    engine.store.subscribe(
      (state) => state.placesSought,
      (sought) => {
        if (sought && sungOver) {
          sungOver.sought = true;
        }
      },
    ),
    engine.store.subscribe(
      (state) => state.places,
      (places) => {
        followOpenedPlace(places);
        if (!places || !sungOver) {
          return;
        }
        const { before, sought, recordingId } = sungOver;
        sungOver = undefined;
        if (recordingId === getActiveId()) {
          const none = sought && isNothingToSingAgain(engine.store.get());
          useProjectStore
            .getState()
            .setPlacesChange(
              comparePlaces(before, places) ??
                (none ? nothingFound : undefined),
            );
        }
      },
    ),
    engine.store.subscribe(
      (state) =>
        (isPlaying(state) && !state.solo) ||
        isRecording(state) ||
        state.range !== undefined,
      (taken) => {
        if (taken) {
          closePlace();
        }
      },
    ),
    engine.store.subscribe(
      (state) => state.range === undefined || isLoopFixed(state),
      (sungOrLeft) => {
        if (sungOrLeft) {
          useProjectStore.getState().setLoopedPlace(undefined);
        }
      },
    ),
    useProjectStore.subscribe(
      (state) => state.spectrogramOpen,
      (open) => {
        if (!open) {
          closePlace();
        }
      },
    ),
    subscribeCardBeside(() => {
      showOpenedPlace();
    }),
    subscribeForeignSeek('place', closeWhenLeft),
    subscribeSystemBack((event) => {
      if (useProjectStore.getState().openedPlace) {
        event.preventDefault();
        closePlace();
      }
    }),
  ];

  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe();
    }
  };
};
