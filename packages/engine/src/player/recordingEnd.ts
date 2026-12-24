import { type EngineSessionMachine } from '@musetric/transport';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isRecording } from '../state.js';
import { type EngineCommandQueue } from './commandQueue.js';
import { type EngineRecorder } from './recorder.js';
import { type EngineStops } from './stops.js';

export type CreateRecordingEndOptions = {
  store: Store<EngineStoreState>;
  session: EngineSessionMachine;
  queue: EngineCommandQueue;
  stops: EngineStops;
  getEngineRecorder: () => EngineRecorder;
};

export type RecordingEnd = {
  stopRecording: () => Promise<void>;
  finishRecording: () => Promise<void>;
};

export const createRecordingEnd = (
  options: CreateRecordingEndOptions,
): RecordingEnd => {
  const { store, session, queue, stops, getEngineRecorder } = options;

  const finishRecording = async () =>
    queue.run(async () => {
      if (!isRecording(store.get())) {
        return;
      }

      session.beginDrain();
      try {
        await getEngineRecorder().finish();
      } finally {
        session.settleDrain();
      }
    });

  return {
    stopRecording: async () => {
      const { take, motion } = store.get();
      if (take === 'arming') {
        if (motion === 'stopped') {
          await stops.stop();
          return;
        }
        stops.cancelArming();
      }
      await finishRecording();
    },
    finishRecording,
  };
};
