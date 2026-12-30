import { type EngineSessionMachine } from '@musetric/transport';
import { type Store } from '../common/store.js';
import { isCountingIn } from '../loopState.js';
import { type EngineStoreState } from '../ownState.js';
import { leavePlace, type PlaceWalk } from '../places/placeWalk.js';
import { type EngineProject } from '../project/index.js';
import { type EngineRange } from '../protocol.cross.js';
import { isPlaying, isRecording, type LoopTryPlan } from '../state.js';
import { type EngineCommandQueue } from './commandQueue.js';
import { type PressPlay, type PressRecord } from './pressPlay.js';
import { type EngineRecorder } from './recorder.js';
import { type TakeRequest } from './takeSession.js';

export type EnginePlayerLoop = {
  openLoop: (range: EngineRange, walk?: PlaceWalk) => void;
  closeLoop: () => void;
  closePlaces: () => void;
  recordTry: (projectId: number, plan: LoopTryPlan) => Promise<void>;
  cancelTry: () => Promise<void>;
  takeBackTry: () => Promise<void>;
  selectTry: (tryId: string | undefined) => void;
  deleteTry: (tryId: string) => void;
  insertTry: (projectId: number, tryId: string) => Promise<boolean>;
  discardTries: () => void;
};

export type CreateEnginePlayerLoopOptions = {
  store: Store<EngineStoreState>;
  session: EngineSessionMachine;
  queue: EngineCommandQueue;
  getProject: () => EngineProject;
  getEngineRecorder: () => EngineRecorder;
  recordTake: (request: TakeRequest) => Promise<boolean>;
  pressRecord: PressRecord;
  pressPlay: PressPlay;
  stop: () => Promise<void>;
  readClock: () => number;
  stopSong: () => Promise<void>;
  moveTo: (frameIndex: number) => void;
  seek: (frameIndex: number) => void;
  setRange: (range: EngineRange | undefined) => void;
  sendRange: () => void;
};

type PlayedRange = Pick<EngineStoreState, 'rangeRepeat' | 'rangeStopFrame'>;

export const createEnginePlayerLoop = (
  options: CreateEnginePlayerLoopOptions,
): EnginePlayerLoop => {
  const { store, session, queue, getProject, getEngineRecorder } = options;
  const { recordTake, pressRecord } = options;
  const { readClock, stopSong, moveTo, seek, setRange } = options;
  let playedBefore: PlayedRange | undefined = undefined;

  const discardTries = () => {
    store.update((draft) => {
      draft.droppedTryIds = [
        ...draft.droppedTryIds,
        ...draft.loopTries.map((item) => item.id),
      ];
      draft.loopTries = [];
      draft.loopSelectedTryId = undefined;
    });
    getProject().discardLoopTries();
  };

  const enterLoop = () => {
    const { range } = store.get();
    if (range && readClock() < range.fromFrame) {
      seek(range.fromFrame);
    }
  };

  store.subscribe(
    (state) => state.loopTryPhase,
    (phase) => {
      if (phase === undefined) {
        enterLoop();
      }
    },
  );

  const finishTry = async () => {
    if (store.get().loopTryPhase === undefined) {
      return;
    }

    session.beginDrain();
    try {
      await getEngineRecorder().finish();
    } finally {
      session.settleDrain();
    }
  };

  const cancelTry = async () => {
    enterLoop();
    await queue.run(finishTry);
  };

  const playAsBefore = async (fromFrame: number, played: PlayedRange) => {
    seek(fromFrame);
    await options.pressPlay(async (start) => {
      await finishTry();
      store.update((draft) => {
        draft.rangeRepeat = played.rangeRepeat;
        draft.rangeStopFrame = played.rangeStopFrame;
      });
      options.sendRange();
      await start();
    });
  };

  const setWalk = (walk: PlaceWalk | undefined) => {
    store.update((draft) => {
      draft.placeWalk = walk;
    });
  };

  return {
    openLoop: (range, walk) => {
      discardTries();
      setWalk(leavePlace(walk ?? store.get().placeWalk));
      setRange(range);
      if (walk) {
        setWalk(walk);
      }
    },
    closeLoop: () => {
      enterLoop();
      void queue.run(finishTry);
      discardTries();
      setWalk(undefined);
      setRange(undefined);
    },
    closePlaces: () => {
      setWalk(undefined);
    },
    recordTry: async (projectId, plan) =>
      pressRecord(async (press) => {
        const currentState = store.get();
        const { range, rangeRepeat, rangeStopFrame } = currentState;
        const playing = isPlaying(currentState);
        if (!range || isRecording(currentState)) {
          return;
        }

        playedBefore = playing ? { rangeRepeat, rangeStopFrame } : undefined;
        const takeId = session.beginTake();
        const failTry = () => {
          store.update((draft) => {
            draft.loopTryPhase = undefined;
          });
          session.failTake();
        };
        try {
          if (playing) {
            await stopSong();
          }
          if (store.get().range !== range) {
            failTry();
            return;
          }
          store.update((draft) => {
            draft.rangeRepeat = 'cycle';
            draft.rangeStopFrame = undefined;
            draft.loopTryPhase = 'armed';
          });
          options.sendRange();
          moveTo(plan.startFrame);
          const started = await recordTake({
            projectId,
            takeId,
            startPlayback: press,
            pass: {
              fromFrame: range.fromFrame,
              sungFrame: plan.sungFrame,
              withoutSong: plan.withoutSong,
            },
          });
          if (started) {
            session.settleTake();
          } else {
            failTry();
          }
        } catch (error) {
          failTry();
          throw error;
        }
      }),
    cancelTry,
    takeBackTry: async () => {
      const { range } = store.get();
      if (!range || !isCountingIn(store.get(), readClock())) {
        await cancelTry();
      } else if (playedBefore) {
        await playAsBefore(range.fromFrame, playedBefore);
      } else {
        await options.stop();
      }
    },
    selectTry: (tryId) => {
      store.update((draft) => {
        draft.loopSelectedTryId = tryId;
      });
      getProject().selectLoopTry(tryId);
    },
    deleteTry: (tryId) => {
      store.update((draft) => {
        draft.loopTries = draft.loopTries.filter((item) => item.id !== tryId);
        draft.droppedTryIds = [...draft.droppedTryIds, tryId];
        if (draft.loopSelectedTryId === tryId) {
          draft.loopSelectedTryId = undefined;
        }
      });
      getProject().deleteLoopTry(tryId);
    },
    insertTry: async (projectId, tryId) => {
      const inserted = await getProject().insertLoopTry(projectId, tryId);
      if (inserted) {
        store.update((draft) => {
          draft.loopTries = draft.loopTries.filter((item) => item.id !== tryId);
          if (draft.loopSelectedTryId === tryId) {
            draft.loopSelectedTryId = undefined;
          }
        });
      }
      return inserted;
    },
    discardTries,
  };
};
