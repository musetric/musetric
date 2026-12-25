import { pitchStepSeconds } from '@musetric/spectrogram';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineProject } from '../project/index.js';
import { type EngineSpectrogram } from '../spectrogram/index.js';
import { getActiveRecording, isRecording } from '../state.js';
import {
  countSungSeconds,
  leastSungSeconds,
  type SongSpan,
} from './coverage.es.js';
import { findInWorker } from './findInWorker.js';
import { type RecordingPiece } from './phrases.es.js';
import { type Place } from './place.js';
import { addPiece, type PieceSong } from './placePiece.js';

type Pieces = readonly RecordingPiece[];

const getPiecesAtRest = (state: EngineStoreState): Pieces | undefined =>
  isRecording(state) ||
  state.range !== undefined ||
  state.statuses.spectrogram !== 'success' ||
  state.frameCount === undefined ||
  state.recordingPieces?.some((piece) =>
    state.droppedTryIds.includes(piece.takeId),
  )
    ? undefined
    : state.recordingPieces;

const isGoneWithPicture = (state: EngineStoreState): boolean =>
  state.statuses.spectrogram === 'lost' && state.solo === undefined;

const hasNewTake = (pieces: Pieces, before: Pieces): boolean =>
  pieces.some((piece) => before.every((old) => old.takeId !== piece.takeId));

type Unmount = () => void;

export type SungSong = PieceSong & {
  phrases: readonly SongSpan[];
};

export type EnginePlaces = {
  follow: (song: SungSong) => Unmount;
};

export type CreateEnginePlacesOptions = {
  store: Store<EngineStoreState>;
  readRecordingPitch: EngineSpectrogram['readRecordingPitch'];
  getProject: () => Pick<EngineProject, 'readLeadLevel'>;
};

export const createEnginePlaces = (
  options: CreateEnginePlacesOptions,
): EnginePlaces => {
  const { store, readRecordingPitch, getProject } = options;

  const setPlaces = (places: Place[] | undefined) => {
    store.update((state) => {
      state.places = places;
      state.placesSought = false;
    });
  };

  const setSought = (sought: boolean) => {
    if (store.get().placesSought !== sought) {
      store.update((state) => {
        state.placesSought = sought;
      });
    }
  };

  const findPlaces = async (
    song: SungSong,
    pieces: Pieces,
    isLate: () => boolean,
  ): Promise<Place[] | undefined> => {
    const { lead, phrases } = song;
    const recording = await readRecordingPitch();
    if (!recording || isLate()) {
      return undefined;
    }
    const found = await findInWorker({
      stepSeconds: pitchStepSeconds,
      lead,
      recording,
      phrases,
      pieces,
    });
    if (isLate()) {
      return undefined;
    }
    const { duration } = store.get();
    const { readLeadLevel } = getProject();
    return Promise.all(
      found.map(async (place) =>
        addPiece(place, { song, duration, readLeadLevel }),
      ),
    );
  };

  return {
    follow: (song) => {
      let left = false;
      let compared: Pieces | undefined = undefined;
      let comparedId: number | undefined = undefined;
      let known: Pieces | undefined = undefined;
      let sung: Pieces | undefined = undefined;

      const followRecording = () => {
        const id = getActiveRecording(store.get())?.id;
        if (id === comparedId) {
          return;
        }
        if (comparedId !== undefined) {
          known = undefined;
        }
        comparedId = id;
        setPlaces(undefined);
      };

      const answer = (pieces: Pieces, places: Place[]) => {
        known = pieces;
        sung = undefined;
        setPlaces(places);
      };

      const compare = async (pieces: Pieces) => {
        compared = pieces;
        followRecording();
        if (countSungSeconds(song.phrases, pieces) < leastSungSeconds) {
          answer(pieces, []);
          return;
        }
        known ??= pieces;
        sung = hasNewTake(pieces, known) ? pieces : undefined;
        setSought(sung !== undefined);
        const isLate = () => left || compared !== pieces;
        const places = await findPlaces(song, pieces, isLate).catch(
          (error: unknown) => {
            console.error('Failed to find the places to sing again', error);
            return undefined;
          },
        );
        if (isLate()) {
          return;
        }
        if (places && getPiecesAtRest(store.get()) === pieces) {
          answer(pieces, places);
        } else {
          compared = undefined;
          setSought(false);
        }
      };

      const followPieces = (pieces: Pieces | undefined) => {
        if (pieces && pieces !== compared) {
          void compare(pieces);
        } else {
          setSought(pieces !== undefined && pieces === sung);
        }
      };

      const unsubscribes = [
        store.subscribe(getPiecesAtRest, followPieces),
        store.subscribe(isGoneWithPicture, () => {
          setPlaces(undefined);
        }),
      ];
      followPieces(getPiecesAtRest(store.get()));

      return () => {
        left = true;
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
        setPlaces(undefined);
      };
    },
  };
};
