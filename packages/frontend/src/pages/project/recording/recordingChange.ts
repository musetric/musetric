import { type api } from '@musetric/api';
import { useMutation } from '@tanstack/react-query';
import { endpoints } from '../../../api/index.js';
import { engine } from '../../../engine/engine.js';
import { type RecordingFailure, useProjectStore } from '../store.js';

const followChange = <Asked>(
  projectId: number,
  toFailure: (asked: Asked, known: number[]) => RecordingFailure,
) => {
  const isVisited = () =>
    useProjectStore.getState().visitedProjectId === projectId;
  const { setRecordingFailure } = useProjectStore.getState();
  return {
    onMutate: () => {
      setRecordingFailure(undefined);
      return engine.store.get().recordings.map((recording) => recording.id);
    },
    onSuccess: (response: api.recording.list.Response) => {
      if (isVisited()) {
        engine.project.applyRecordings(response.recordings);
      }
    },
    onError: (_error: Error, asked: Asked, known: number[] = []) => {
      if (isVisited()) {
        setRecordingFailure(toFailure(asked, known));
      }
    },
  };
};

export const useCreateRecording = (projectId: number) =>
  useMutation({
    ...endpoints.recording.create(projectId),
    ...followChange<void>(projectId, (_asked, known) => ({
      change: 'create',
      isMade: (activeId) => !known.includes(activeId),
    })),
  });

export const useActivateRecording = (projectId: number) =>
  useMutation({
    ...endpoints.recording.activate(projectId),
    ...followChange<number>(projectId, (asked) => ({
      change: 'activate',
      isMade: (activeId) => activeId === asked,
    })),
  });
