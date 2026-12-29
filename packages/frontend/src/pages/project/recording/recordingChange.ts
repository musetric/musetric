import { type api } from '@musetric/api';
import {
  type MutationFunctionContext,
  useMutation,
} from '@tanstack/react-query';
import {
  type ChangeFailure,
  toChangeFailure,
} from '../../../api/changeFailure.js';
import { type RecordingRename } from '../../../api/endpoints/recording.js';
import { endpoints } from '../../../api/index.js';
import { engine } from '../../../engine/engine.js';
import { type RecordingFailure, useProjectStore } from '../store.js';

const isVisited = (projectId: number) =>
  useProjectStore.getState().visitedProjectId === projectId;

const applyAnswer = (projectId: number) => ({
  onSuccess: (response: api.recording.list.Response) => {
    if (isVisited(projectId)) {
      engine.project.applyRecordings(response.recordings);
    }
  },
});

const tellFailure = <Asked>(
  projectId: number,
  toFailure: (
    asked: Asked,
    known: number[],
  ) => Omit<RecordingFailure, keyof ChangeFailure> | undefined,
) => {
  const { setRecordingFailure } = useProjectStore.getState();
  return {
    onMutate: () => {
      setRecordingFailure(undefined);
      return engine.store.get().recordings.map((recording) => recording.id);
    },
    onError: (
      error: Error,
      asked: Asked,
      known: number[] | undefined,
      context: MutationFunctionContext,
    ) => {
      if (isVisited(projectId)) {
        const failure = toFailure(asked, known ?? []);
        setRecordingFailure(
          failure && { ...failure, ...toChangeFailure(error, context) },
        );
      }
    },
  };
};

export const useCreateRecording = (projectId: number) =>
  useMutation({
    ...endpoints.recording.create(projectId),
    ...applyAnswer(projectId),
    ...tellFailure<void>(projectId, (_asked, known) => ({
      change: 'create',
      isMade: (recordings) =>
        recordings.some(
          (recording) => recording.active && !known.includes(recording.id),
        ),
    })),
  });

export const useActivateRecording = (projectId: number) =>
  useMutation({
    ...endpoints.recording.activate(projectId),
    ...applyAnswer(projectId),
    ...tellFailure<number>(projectId, (asked) => ({
      change: 'activate',
      isMade: (recordings) =>
        recordings.some(
          (recording) => recording.active && recording.id === asked,
        ),
    })),
  });

export const useRenameRecording = (projectId: number) =>
  useMutation({
    ...endpoints.recording.edit(projectId),
    ...tellFailure<RecordingRename>(projectId, (asked) =>
      useProjectStore.getState().renamingRecordingId === asked.recordingId
        ? undefined
        : {
            change: 'rename',
            isMade: (recordings) =>
              recordings.some(
                (recording) =>
                  recording.id === asked.recordingId &&
                  recording.name === asked.name,
              ),
          },
    ),
  });

export const useRemoveRecording = (projectId: number) =>
  useMutation({
    ...endpoints.recording.remove(projectId),
    ...tellFailure<number>(projectId, (asked) =>
      useProjectStore.getState().deletingRecordingId === asked
        ? undefined
        : {
            change: 'remove',
            isMade: (recordings) =>
              recordings.every((recording) => recording.id !== asked),
          },
    ),
  });
