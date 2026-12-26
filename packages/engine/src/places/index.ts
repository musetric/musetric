import { type EngineStoreState } from '../ownState.js';
import { type SungPitch } from '../pitchAxis/axis.cross.js';
import { type EngineRange } from '../protocol.cross.js';
import { getActiveRecording } from '../state.js';
import { type VoiceStretch } from './closeness.cross.js';
import { countSungSeconds } from './coverage.es.js';
import {
  describePieces,
  getPiecesAtRest,
  hasNewTake,
  hasTryNotKept,
  type Pieces,
} from './heardPieces.js';
import {
  type JudgedRow,
  type Judgement,
  type JudgeOptions,
  judgePieces,
  type SungSong,
} from './judgePieces.js';
import { createLiveVoice } from './liveVoice.js';

const isGoneWithPicture = (state: EngineStoreState): boolean =>
  state.statuses.spectrogram === 'lost' && state.solo === undefined;

const forgetPlaces = (state: EngineStoreState) => {
  state.places = undefined;
  state.placesSought = false;
  state.placesJudgedSeconds = 0;
  state.placeWalk = undefined;
  state.judgedVoice = undefined;
};

type Unmount = () => void;

type Judging = {
  pieces: Pieces;
  kept: boolean;
};

export type EnginePlaces = {
  follow: (song: SungSong) => Unmount;
};

export const createEnginePlaces = (options: JudgeOptions): EnginePlaces => {
  const { store, spectrogram } = options;
  let hear: ((sung: SungPitch) => void) | undefined = undefined;
  spectrogram.listenToSinger((sung) => hear?.(sung));

  const setSought = (sought: boolean) => {
    if (store.get().placesSought !== sought) {
      store.update((state) => {
        state.placesSought = sought;
      });
    }
  };

  return {
    follow: (song) => {
      const live = createLiveVoice(song.lead);
      const judged = new Map<string, Judgement>();
      let judging: Judging | undefined = undefined;
      let recordingId: number | undefined = undefined;
      let known: Pieces | undefined = undefined;
      let sung: Pieces | undefined = undefined;
      let liveTakeId: string | undefined = undefined;

      const followRecording = () => {
        const id = getActiveRecording(store.get())?.id;
        if (id === recordingId) {
          return;
        }
        if (recordingId !== undefined) {
          known = undefined;
          judged.clear();
          store.update(forgetPlaces);
        }
        recordingId = id;
      };

      const remember = (pieces: Pieces, judgement: Judgement) => {
        if (store.get().range === undefined) {
          judged.clear();
        }
        judged.set(describePieces(pieces), judgement);
      };

      const tell = (judgement: Judgement, row: JudgedRow | undefined) => {
        liveTakeId = undefined;
        store.update((state) => {
          state.judgedVoice = judgement.voice;
          state.placesSought = false;
          if (row) {
            state.places = row.places;
            state.placesJudgedSeconds = row.judgedSeconds;
          }
        });
      };

      const tellKept = (
        pieces: Pieces,
        judgement: Judgement,
        row: JudgedRow,
      ) => {
        known = pieces;
        sung = undefined;
        tell(judgement, row);
      };

      const awaitJudgement = (next: Judging) => {
        const { pieces, kept } = next;
        if (kept) {
          known ??= pieces;
          const isNew =
            hasNewTake(pieces, known) &&
            countSungSeconds(song.phrases, pieces) > 0;
          sung = isNew ? pieces : undefined;
        }
        const heardBefore = judged.get(describePieces(pieces))?.voice;
        const staysLive = pieces.some((piece) => piece.takeId === liveTakeId);
        store.update((state) => {
          state.placesSought = kept && sung !== undefined;
          if (!staysLive) {
            state.judgedVoice = heardBefore;
          }
        });
      };

      const judge = async (next: Judging): Promise<boolean> => {
        judging = next;
        awaitJudgement(next);
        const isLate = () => judging !== next;
        const judgement = await judgePieces(options, {
          ...next,
          song,
          isLate,
        }).catch((error: unknown) => {
          console.error('Failed to judge the voice of the recording', error);
          return undefined;
        });
        if (isLate()) {
          return false;
        }
        judging = undefined;
        if (judgement) {
          remember(next.pieces, judgement);
          return true;
        }
        setSought(false);
        return false;
      };

      const followPieces = () => {
        const pieces = getPiecesAtRest(store.get());
        if (!pieces) {
          setSought(false);
          return;
        }
        followRecording();
        const kept = !hasTryNotKept(store.get());
        const judgement = judged.get(describePieces(pieces));
        if (judgement && !kept) {
          judging = undefined;
          tell(judgement, undefined);
        } else if (judgement?.row) {
          judging = undefined;
          tellKept(pieces, judgement, judgement.row);
        } else if (judging?.pieces === pieces && judging.kept === kept) {
          setSought(pieces === sung);
        } else {
          void judge({ pieces, kept }).then((isJudged) => {
            if (isJudged) {
              followPieces();
            }
          });
        }
      };

      const tellLive = (stretches: VoiceStretch[]) => {
        liveTakeId = store.get().takeId;
        store.update((state) => {
          state.judgedVoice = { stretches, arrows: [] };
        });
      };

      const beginTry = (range: EngineRange) => {
        live.begin(range);
        if (store.get().pictureOpen) {
          tellLive([]);
        } else {
          store.update((state) => {
            state.judgedVoice = undefined;
          });
        }
      };

      const unsubscribes = [
        store.subscribe(getPiecesAtRest, followPieces),
        store.subscribe(hasTryNotKept, followPieces),
        store.subscribe(isGoneWithPicture, () => {
          store.update(forgetPlaces);
        }),
        store.subscribe(
          (state) => state.loopTryPhase !== undefined,
          (trying) => {
            const { range, songAside } = store.get();
            if (trying && range && !songAside) {
              beginTry(range);
            }
          },
        ),
      ];
      hear = (pitch) => {
        const { loopTryPhase, songAside } = store.get();
        if (loopTryPhase && !songAside && pitch.takeOctave !== undefined) {
          tellLive(live.hear(pitch));
        }
      };
      followPieces();

      return () => {
        judging = undefined;
        hear = undefined;
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
        store.update(forgetPlaces);
      };
    },
  };
};
