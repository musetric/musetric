import {
  getActiveRecording,
  isNothingToSingAgain,
  isRecording,
  type Place,
} from '@musetric/engine';
import { noop } from '@tanstack/react-query';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { comparePlaces } from './comparePlaces.js';

const getActiveId = () => getActiveRecording(engine.store.get())?.id;

const readWaveAhead = (): (() => void) => {
  let forget: (() => void) | undefined = undefined;
  const ask = () => {
    if (engine.store.get().places) {
      forget ??= engine.project.voiceWave.subscribe(noop);
    }
  };
  ask();
  const unsubscribe = engine.store.subscribe((state) => state.places, ask);
  return () => {
    unsubscribe();
    forget?.();
  };
};

type SungOver = {
  before: readonly Place[];
  sought: boolean;
  recordingId?: number;
};

export const followPlaces = (): (() => void) => {
  let sungOver: SungOver | undefined = undefined;

  const unsubscribes = [
    readWaveAhead(),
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
              comparePlaces(before, places) ?? (none ? 'none' : undefined),
            );
        }
      },
    ),
  ];

  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe();
    }
  };
};
