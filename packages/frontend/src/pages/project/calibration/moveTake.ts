import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';

export type TakeMove = {
  projectId: number;
  takeId: string;
  movedFrames: number;
};

export const moveTake = async (move: TakeMove): Promise<boolean> => {
  const { projectId, takeId, movedFrames } = move;
  const outcome = await engine.project.changeTake(projectId, takeId, {
    movedFrames,
  });
  if (outcome.status !== 'changed') {
    return false;
  }
  const { visitedProjectId, setDoneWork } = useProjectStore.getState();
  if (visitedProjectId === projectId) {
    setDoneWork('takeInTime');
  }
  return true;
};
