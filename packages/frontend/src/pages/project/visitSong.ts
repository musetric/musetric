import { engine } from '../../engine/engine.js';
import { useProjectStore } from './store.js';

const startWith = (visitedProjectId: number | undefined) => {
  const { detailsView, spectrogramOpen, chordsOpen } =
    useProjectStore.getState();
  useProjectStore.setState(
    {
      ...useProjectStore.getInitialState(),
      detailsView,
      spectrogramOpen,
      chordsOpen,
      visitedProjectId,
    },
    true,
  );
  engine.microphoneAccess.closeBox();
};

export const visitSong = (projectId: number): (() => void) => {
  startWith(projectId);
  const leaveOctave = engine.voiceOctave.open(projectId);
  return () => {
    leaveOctave();
    startWith(undefined);
  };
};
