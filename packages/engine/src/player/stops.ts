import { type EngineSessionMachine } from '@musetric/transport';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isPlaying, isRecording } from '../state.js';
import { type EngineCommandQueue } from './commandQueue.js';
import { type StartWatch } from './outputWake.js';
import { type EnginePlayback } from './playback.js';
import { type EngineRecorder } from './recorder.js';

type StopsAtBreak = (sinceMs: number) => Promise<boolean>;

export type EngineStops = {
  readStops: () => number;
  watchStart: () => StartWatch;
  cancelArming: () => void;
  stopInQueue: () => Promise<void>;
  stop: () => Promise<void>;
  leaveOutput: () => Promise<void>;
  answerBreak: (sinceMs: number, stopsSong: StopsAtBreak) => Promise<void>;
};

export type CreateEngineStopsOptions = {
  store: Store<EngineStoreState>;
  session: EngineSessionMachine;
  queue: EngineCommandQueue;
  getEngineRecorder: () => EngineRecorder;
  getEnginePlayback: () => EnginePlayback;
};

export const createEngineStops = (
  options: CreateEngineStopsOptions,
): EngineStops => {
  const { store, session, queue } = options;
  const { getEngineRecorder, getEnginePlayback } = options;
  let stops = 0;
  let stopped = Promise.withResolvers<void>();

  const cancelArming = () => {
    stops += 1;
    stopped.resolve();
    stopped = Promise.withResolvers<void>();
    if (store.get().take === 'arming') {
      getEngineRecorder().cancel();
    }
  };

  const stopInQueue = async () => {
    const recording = isRecording(store.get());
    session.beginStop();
    try {
      if (recording) {
        await getEngineRecorder().stop();
      } else {
        await getEnginePlayback().stop();
      }
    } finally {
      session.settleStop();
    }
  };

  const stopLostSong = async () => {
    const state = store.get();
    const playback = getEnginePlayback();
    if (!isPlaying(state) && !isRecording(state) && !playback.readPlaying()) {
      return;
    }
    try {
      await stopInQueue();
    } finally {
      if (playback.readPlaying()) {
        await playback.stop();
      }
    }
  };

  const leaveOutput = async () => {
    cancelArming();
    return queue.runLossStop(stopLostSong);
  };

  return {
    readStops: () => stops,
    watchStart: () => {
      const stopsBefore = stops;
      return {
        stopped: stopped.promise,
        isWanted: () => stopsBefore === stops,
      };
    },
    cancelArming,
    stopInQueue,
    stop: async () => {
      cancelArming();
      return queue.runStop(stopInQueue);
    },
    leaveOutput,
    answerBreak: async (sinceMs, stopsSong) => {
      const releaseStarts = queue.holdStarts();
      try {
        if (await stopsSong(sinceMs)) {
          await leaveOutput();
        }
      } catch (error) {
        console.error('The player failed to stop at a lost output', error);
      } finally {
        getEnginePlayback().unmute();
        releaseStarts();
      }
    },
  };
};
