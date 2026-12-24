import { type StemType, stemTypes } from '@musetric/audio/es';
import axios from 'axios';
import { getStemBlobIds } from '../audioRequest/audioRequest.worker.js';
import { hostRetryDelayMs } from './hostRetry.cross.js';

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
    const names = await getStemBlobIds(song.projectId, signal);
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
  close: () => void;
};

export const createSongGuard = (): SongGuard => {
  const lifetime = new AbortController();
  let asking = false;
  let latest = 0;

  const askLatest = async (song: OpenedSong): Promise<boolean | undefined> => {
    const asked = latest;
    const there = await isSongThere(song, lifetime.signal);
    return there && asked !== latest ? askLatest(song) : there;
  };

  return {
    isAsking: () => asking,
    ask: async (song) => {
      latest += 1;
      if (asking) {
        return undefined;
      }
      asking = true;
      const there = await askLatest(song);
      asking = false;
      return there;
    },
    close: () => {
      lifetime.abort();
    },
  };
};
