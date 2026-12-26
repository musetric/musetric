import { type EngineState, isRecording } from '@musetric/engine';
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
  const outcome = await engine.project.changeTake(projectId, takeId, {
    gainDb: take.gainDb + addedDb,
  });
  if (outcome.status !== 'changed') {
    return outcome.status === 'missing';
  }
  const state = engine.store.get();
  if (isRecording(state) || state.voiceLevel !== take.microphone) {
    await engine.project.changeTake(projectId, takeId, outcome.before);
    return true;
  }
  const { asideDb } = state.voiceLevel;
  engine.voiceLevel.keepHeard({ heardDb: asideDb - addedDb, asideDb });
  const { visitedProjectId, setDoneWork } = useProjectStore.getState();
  if (visitedProjectId === projectId) {
    setDoneWork('takeAsLoud');
  }
  return true;
};
