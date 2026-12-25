import {
  type EngineState,
  getActiveRecording,
  isRecording,
} from '@musetric/engine';
import { engine } from '../../../../engine/engine.js';
import { useProjectStore } from '../../store.js';

export type TakeCorrection = {
  projectId: number;
  take: Pick<
    NonNullable<EngineState['heardTake']>,
    'takeId' | 'gainDb' | 'microphone'
  >;
  addedDb: number;
};

export const correctTake = async (
  correction: TakeCorrection,
): Promise<boolean> => {
  const { projectId, take, addedDb } = correction;
  const { takeId } = take;
  const recordingId = getActiveRecording(engine.store.get())?.id;
  const outcome = await engine.project.changeTake(projectId, takeId, {
    gainDb: take.gainDb + addedDb,
  });
  if (outcome.status !== 'changed') {
    return outcome.status === 'missing';
  }
  const putTakeBack = async () =>
    engine.project.changeTake(projectId, takeId, outcome.before);
  const state = engine.store.get();
  if (isRecording(state) || state.voiceLevel !== take.microphone) {
    await putTakeBack();
    return true;
  }
  const { asideDb } = state.voiceLevel;
  const putMicrophoneBack = engine.voiceLevel.keepHeard({
    heardDb: asideDb - addedDb,
    asideDb,
  });
  const { visitedProjectId, setCorrectedTake } = useProjectStore.getState();
  if (visitedProjectId === projectId) {
    const putBack = async () => {
      const { status } = await putTakeBack();
      if (status === 'failed') {
        return;
      }
      putMicrophoneBack();
      setCorrectedTake(undefined);
    };
    setCorrectedTake({ recordingId, addedDb, putBack });
  }
  return true;
};
