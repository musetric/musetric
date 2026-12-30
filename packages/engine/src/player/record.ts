import { type EngineSessionMachine } from '@musetric/transport';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isPlaying, isRecording } from '../state.js';
import { bindMeasuredTake } from './measureRecord.js';
import { type PressRecord } from './pressPlay.js';
import { type TakeRequest } from './takeSession.js';

type RecordOptions = {
  store: Store<EngineStoreState>;
  session: EngineSessionMachine;
  pressRecord: PressRecord;
  recordTake: (request: TakeRequest) => Promise<boolean>;
  readStops: () => number;
};

export const createRecord =
  (options: RecordOptions) =>
  async (
    projectId: number,
    bind?: (takeId: string) => Promise<void>,
    stopVersion?: number,
  ): Promise<string | undefined> => {
    const { store, session, pressRecord, recordTake, readStops } = options;
    const measured = import.meta.env.frontendMeasure === 'true' && bind;
    let started: string | undefined = undefined;
    await pressRecord(async (press) => {
      if (measured && stopVersion !== readStops())
        throw new Error('The measured take was cancelled before starting');
      const state = store.get();
      if (isRecording(state) || (measured && isPlaying(state))) {
        if (measured)
          throw new Error(
            'The measurement cannot start during playback or recording',
          );
        return;
      }
      const playing = isPlaying(state);
      const takeId = session.beginTake();
      try {
        if (measured) await bindMeasuredTake(measured, takeId, readStops);
        const startPlayback = !playing && press;
        if (await recordTake({ projectId, takeId, startPlayback })) {
          session.settleTake();
          started = takeId;
        } else {
          if (measured) throw new Error('The measured take did not start');
          session.failTake();
        }
      } catch (error) {
        session.failTake();
        throw error;
      }
    });
    return started;
  };
