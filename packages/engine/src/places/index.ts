import { pitchStepSeconds } from '@musetric/spectrogram';
import { createControlledPromise } from '@musetric/utils';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineSpectrogram } from '../spectrogram/index.js';
import { getActiveRecording, isRecording } from '../state.js';
import {
  countSungSeconds,
  leastSungSeconds,
  type SongSpan,
} from './coverage.es.js';
import { type RecordingPiece } from './phrases.es.js';
import { type Place, type PlacesInput } from './places.es.js';
import placesWorkerUrl from './places.worker.ts?worker&url';
import { placesChannel } from './protocol.cross.js';

const findInWorker = async (input: PlacesInput): Promise<Place[]> => {
  const worker = new Worker(placesWorkerUrl, { type: 'module' });
  const port = placesChannel.outbound(worker);
  const search = createControlledPromise<Place[]>();
  worker.onerror = () => {
    search.reject(new Error('The worker of the places failed'));
  };
  port.bindHandlers({
    found: (message) => {
      search.resolve(message.places);
    },
  });
  port.methods.find(input);
  try {
    return await search.promise;
  } finally {
    worker.terminate();
  }
};

const getPiecesAtRest = (
  state: EngineStoreState,
): readonly RecordingPiece[] | undefined =>
  isRecording(state) ||
  state.range !== undefined ||
  state.statuses.spectrogram !== 'success' ||
  state.frameCount === undefined
    ? undefined
    : state.recordingPieces;

type Unmount = () => void;

export type SungSong = {
  lead: Float32Array;
  phrases: readonly SongSpan[];
};

export type EnginePlaces = {
  follow: (song: SungSong) => Unmount;
};

export type CreateEnginePlacesOptions = {
  store: Store<EngineStoreState>;
  readRecordingPitch: EngineSpectrogram['readRecordingPitch'];
};

export const createEnginePlaces = (
  options: CreateEnginePlacesOptions,
): EnginePlaces => {
  const { store, readRecordingPitch } = options;

  const setPlaces = (places: Place[] | undefined) => {
    store.update((state) => {
      state.places = places;
    });
  };

  const findPlaces = async (
    song: SungSong,
    pieces: readonly RecordingPiece[],
  ): Promise<Place[] | undefined> => {
    const { lead, phrases } = song;
    if (countSungSeconds(phrases, pieces) < leastSungSeconds) {
      return [];
    }
    const recording = await readRecordingPitch();
    return (
      recording &&
      (await findInWorker({
        stepSeconds: pitchStepSeconds,
        lead,
        recording,
        phrases,
        pieces,
      }))
    );
  };

  return {
    follow: (song) => {
      let left = false;
      let compared: readonly RecordingPiece[] | undefined = undefined;
      let comparedId: number | undefined = undefined;

      const compare = async (pieces: readonly RecordingPiece[] | undefined) => {
        if (!pieces || pieces === compared) {
          return;
        }
        compared = pieces;
        const recordingId = getActiveRecording(store.get())?.id;
        if (recordingId !== comparedId) {
          comparedId = recordingId;
          setPlaces(undefined);
        }
        const places = await findPlaces(song, pieces).catch(
          (error: unknown) => {
            console.error('Failed to find the places to sing again', error);
            return undefined;
          },
        );
        if (left || compared !== pieces) {
          return;
        }
        if (places && getPiecesAtRest(store.get()) === pieces) {
          setPlaces(places);
        } else {
          compared = undefined;
        }
      };

      const unsubscribe = store.subscribe(getPiecesAtRest, (pieces) => {
        void compare(pieces);
      });
      void compare(getPiecesAtRest(store.get()));

      return () => {
        left = true;
        unsubscribe();
        setPlaces(undefined);
      };
    },
  };
};
