import { type Engine } from '@musetric/engine';
import { type QueryClient } from '@tanstack/react-query';

export const refreshRecordingWaves = (
  project: Pick<Engine['project'], 'subscribeRecordingWave'>,
  projectId: number,
  queryClient: QueryClient,
): (() => void) => {
  let listening = true;
  const unsubscribe = project.subscribeRecordingWave((event) => {
    if (event.projectId !== projectId) return;
    const queryKey =
      event.recordingId === undefined
        ? ['recording', 'wave', projectId]
        : ['recording', 'wave', projectId, event.recordingId];
    const filters = { queryKey, exact: event.recordingId !== undefined };
    void queryClient.cancelQueries(filters).then(() => {
      if (listening) {
        void queryClient.invalidateQueries({
          ...filters,
          refetchType: 'active',
        });
      }
    });
  });
  return () => {
    listening = false;
    unsubscribe();
  };
};
