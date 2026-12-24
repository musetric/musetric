import { engine } from '../../../engine/engine.js';
import { type MovedTake, useProjectStore } from '../store.js';

export type TakeMove = Omit<MovedTake, 'movedFrames'> & {
  toFrames: number;
};

export const moveTake = async (move: TakeMove): Promise<boolean> => {
  const { projectId, takeId, laterSeconds, toFrames } = move;
  const outcome = await engine.project.changeTake(projectId, takeId, {
    movedFrames: toFrames,
  });
  if (outcome.status !== 'changed') {
    return false;
  }
  const { visitedProjectId, setMovedTake } = useProjectStore.getState();
  if (visitedProjectId === projectId) {
    const { movedFrames = 0 } = outcome.before;
    setMovedTake({ projectId, takeId, laterSeconds, movedFrames });
  }
  return true;
};
