import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import axios from 'axios';
import { type ProjectAudio } from './audio.worker.js';
import { type TakeChange, type TakeChangeOutcome } from './takeChange.cross.js';

const notFound = 404;

export type StoredTake = {
  projectId: number;
  recordingId: number;
  takeId: string;
};

export const changeStoredTake = async (
  audio: Pick<ProjectAudio, 'changeTake' | 'settleTake'>,
  take: StoredTake,
  change: TakeChange,
): Promise<TakeChangeOutcome> => {
  const { projectId, recordingId, takeId } = take;
  const before = audio.changeTake(takeId, change);
  if (!before) {
    return { status: 'missing' };
  }
  try {
    await requestWithAxios(axios, api.recording.changeTake.base, {
      params: { projectId, recordingId, takeId },
      data: change,
    });
    return { status: 'changed', before };
  } catch (error) {
    audio.changeTake(takeId, before);
    if (axios.isAxiosError(error) && error.response?.status === notFound) {
      return { status: 'missing' };
    }
    console.error('Failed to change a take', error);
    return { status: 'failed' };
  } finally {
    audio.settleTake(takeId);
  }
};
