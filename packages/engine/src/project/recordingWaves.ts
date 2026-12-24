type RecordingWaveListener = (event: {
  projectId: number;
  recordingId?: number;
}) => void;

export type RecordingWaves = {
  subscribe: (listener: RecordingWaveListener) => () => void;
  tell: RecordingWaveListener;
};

export const createRecordingWaves = (): RecordingWaves => {
  const listeners = new Set<RecordingWaveListener>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tell: (event) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
};
