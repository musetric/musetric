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

const sendChange = async (
  take: StoredTake,
  change: TakeChange,
): Promise<TakeChangeOutcome['status']> => {
  try {
    await requestWithAxios(axios, api.recording.changeTake.base, {
      params: take,
      data: change,
    });
    return 'changed';
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === notFound) {
      return 'missing';
    }
    console.error('Failed to change a take', error);
    return 'failed';
  }
};

export type StoredTakes = {
  change: (take: StoredTake, change: TakeChange) => Promise<TakeChangeOutcome>;
};

export const createStoredTakes = (
  audio: Pick<ProjectAudio, 'changeTake'>,
): StoredTakes => {
  let lastSent: Promise<unknown> = Promise.resolve();

  return {
    change: async (take, change) => {
      const started = audio.changeTake(take.takeId, change);
      if (!started) {
        return { status: 'missing' };
      }
      const sent = lastSent.then(async () => sendChange(take, change));
      lastSent = sent;
      const status = await sent;
      if (status !== 'changed') {
        started.refuse();
        return { status };
      }
      started.accept();
      return { status, before: started.before };
    },
  };
};
