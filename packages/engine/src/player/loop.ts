import { type EngineSessionMachine } from '@musetric/transport';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineProject } from '../project/index.js';
import { type EngineRange } from '../protocol.cross.js';
import { isPlaying, isRecording } from '../state.js';
import { type EngineCommandQueue } from './commandQueue.js';
import { type Press, type PressRecord } from './pressPlay.js';
import { type EngineRecorder } from './recorder.js';

export type EnginePlayerLoop = {
  openLoop: (range: EngineRange) => void;
  lockLoop: () => void;
  closeLoop: () => void;
  recordTry: (projectId: number) => Promise<void>;
  cancelTry: () => Promise<void>;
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
  recordTake: (
    projectId: number,
    takeId: string,
    startPlayback: Press | false,
    pass: boolean,
  ) => Promise<boolean>;
  pressRecord: PressRecord;
  seek: (frameIndex: number) => void;
  setRange: (range: EngineRange | undefined) => void;
  sendRange: () => void;
};

export const createEnginePlayerLoop = (
  options: CreateEnginePlayerLoopOptions,
): EnginePlayerLoop => {
  const { store, session, queue, getProject, getEngineRecorder } = options;
  const { recordTake, pressRecord } = options;
  const { seek, setRange } = options;

  const discardTries = () => {
    store.update((draft) => {
      draft.loopTries = [];
      draft.loopSelectedTryId = undefined;
    });
    getProject().discardLoopTries();
  };

  const cancelTry = async () => {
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

  return {
    openLoop: (range) => {
      discardTries();
      store.update((draft) => {
        draft.loopStage = 'range';
      });
      setRange(range);
    },
    lockLoop: () => {
      store.update((draft) => {
        draft.loopStage = 'sing';
      });
    },
    closeLoop: () => {
      void queue.run(cancelTry);
      discardTries();
      store.update((draft) => {
        draft.loopStage = undefined;
      });
      setRange(undefined);
    },
    recordTry: async (projectId) =>
      pressRecord(async (press) => {
        const currentState = store.get();
        const { range } = currentState;
        const playing = isPlaying(currentState);
        if (
          !range ||
          currentState.loopStage !== 'sing' ||
          isRecording(currentState)
        ) {
          return;
        }

        if (!playing) {
          seek(range.fromFrame);
        }
        store.update((draft) => {
          draft.rangeRepeat = 'cycle';
          draft.rangeStopFrame = undefined;
          draft.loopTryPhase = 'armed';
        });
        options.sendRange();
        const takeId = session.beginTake();
        const failTry = () => {
          store.update((draft) => {
            draft.loopTryPhase = undefined;
          });
          session.failTake(playing);
        };
        try {
          if (await recordTake(projectId, takeId, !playing && press, true)) {
            session.settleTake();
          } else {
            failTry();
          }
        } catch (error) {
          failTry();
          throw error;
        }
      }),
    cancelTry: async () => queue.run(cancelTry),
    selectTry: (tryId) => {
      store.update((draft) => {
        draft.loopSelectedTryId = tryId;
      });
      getProject().selectLoopTry(tryId);
    },
    deleteTry: (tryId) => {
      store.update((draft) => {
        draft.loopTries = draft.loopTries.filter((item) => item.id !== tryId);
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
