import { type StemType, stemTypes } from '@musetric/audio/es';
import axios from 'axios';
import { getStemBlobIds } from '../audioRequest/audioRequest.worker.js';
import { hostRetryDelayMs, hostSilenceMs } from './hostRetry.cross.js';

const isMissing = (error: unknown) =>
  axios.isAxiosError(error) &&
  error.response?.status === axios.HttpStatusCode.NotFound;

export type StemBlobIds = Record<StemType, string>;

export const isSameSong = (
  told: Partial<StemBlobIds>,
  opened: StemBlobIds,
): boolean => stemTypes.every((stem) => told[stem] === opened[stem]);

export type OpenedSong = {
  projectId: number;
  stemBlobIds: StemBlobIds;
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
    return isSameSong(names, song.stemBlobIds);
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
