import { type StemType, stemTypes } from '@musetric/audio/es';
import axios from 'axios';
import { getStemBlobIds } from '../audioRequest/audioRequest.worker.js';
import { hostRetryDelayMs, hostSilenceMs } from './hostRetry.cross.js';

const isMissing = (error: unknown) =>
  axios.isAxiosError(error) &&
  error.response?.status === axios.HttpStatusCode.NotFound;

export type OpenedSong = {
  projectId: number;
  stemBlobIds: Record<StemType, string>;
};

export const askForSong = async (
  song: OpenedSong,
  signal: AbortSignal,
): Promise<boolean> => {
  try {
    const names = await getStemBlobIds(
      song.projectId,
      AbortSignal.any([signal, AbortSignal.timeout(hostSilenceMs)]),
    );
    return stemTypes.every((stem) => names[stem] === song.stemBlobIds[stem]);
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
};

export const isSongThere = async (
  song: OpenedSong,
  signal: AbortSignal,
  attempt = 0,
): Promise<boolean | undefined> => {
  const there = await askForSong(song, signal).catch(() => undefined);
  if (signal.aborted) {
    return undefined;
  }
  if (there !== undefined) {
    return there;
  }
  await new Promise((resolve) => {
    setTimeout(resolve, hostRetryDelayMs(attempt));
  });
  return isSongThere(song, signal, attempt + 1);
};

export type SongGuard = {
  isAsking: () => boolean;
  ask: (song: OpenedSong) => Promise<boolean | undefined>;
  drop: () => void;
};

export const createSongGuard = (): SongGuard => {
  let question: AbortController | undefined = undefined;

  const drop = () => {
    question?.abort();
    question = undefined;
  };

  return {
    isAsking: () => question !== undefined,
    ask: async (song) => {
      drop();
      const asked = new AbortController();
      question = asked;
      const there = await isSongThere(song, asked.signal);
      if (question !== asked) {
        return undefined;
      }
      question = undefined;
      return there;
    },
    drop,
  };
};
