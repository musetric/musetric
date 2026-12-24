import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import axios from 'axios';
import { type ProjectAudio } from './audio.worker.js';
import { type TakeChange, type TakeChangeOutcome } from './takeChange.cross.js';
import { type TakeDelivery } from './takeDelivery.worker.js';

const notFound = 404;

export type StoredTake = {
  projectId: number;
  recordingId: number;
  takeId: string;
};

type TakeStatus = TakeChangeOutcome['status'];

const sendChange = async (
  take: StoredTake,
  change: TakeChange,
): Promise<TakeStatus | 'unreached'> => {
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
    return axios.isAxiosError(error) && !error.response
      ? 'unreached'
      : 'failed';
  }
};

const isOnlyOctave = (change: TakeChange) =>
  change.gainDb === undefined && change.movedFrames === undefined;

export type TakeLinks = Pick<
  TakeDelivery,
  'holds' | 'setOctave' | 'isLinked' | 'nextLink'
>;

const sendWhileSung = async (
  take: StoredTake,
  change: TakeChange,
  links: TakeLinks,
  link?: Promise<number | undefined>,
): Promise<TakeStatus> => {
  if (link) {
    const octave = await link;
    if (isOnlyOctave(change) && change.octave === octave) {
      return 'changed';
    }
  }
  const nextLink = links.nextLink(take.takeId);
  const status = await sendChange(take, change);
  if (status !== 'unreached') {
    return status;
  }
  return links.holds(take.takeId)
    ? sendWhileSung(take, change, links, nextLink)
    : 'failed';
};

const sendOnce = async (
  take: StoredTake,
  change: TakeChange,
): Promise<TakeStatus> => {
  const status = await sendChange(take, change);
  return status === 'unreached' ? 'failed' : status;
};

export type StoredTakes = {
  change: (take: StoredTake, change: TakeChange) => Promise<TakeChangeOutcome>;
};

export const createStoredTakes = (
  audio: Pick<ProjectAudio, 'changeTake'>,
  linksOf: (takeId: string) => TakeLinks | undefined,
): StoredTakes => {
  const lastSent = new Map<string, Promise<unknown>>();

  return {
    change: async (take, change) => {
      const { takeId } = take;
      const started = audio.changeTake(takeId, change);
      if (!started) {
        return { status: 'missing' };
      }
      const { before } = started;
      const links = linksOf(takeId);
      if (change.octave !== undefined) {
        links?.setOctave(takeId, change.octave);
      }
      const send = async () => {
        if (!links) {
          return sendOnce(take, change);
        }
        return links.isLinked(takeId)
          ? sendWhileSung(take, change, links)
          : sendWhileSung(take, change, links, links.nextLink(takeId));
      };
      const sent = (lastSent.get(takeId) ?? Promise.resolve()).then(send);
      lastSent.set(takeId, sent);
      const status = await sent;
      if (lastSent.get(takeId) === sent) {
        lastSent.delete(takeId);
      }
      if (status !== 'changed') {
        started.refuse();
        if (before.octave !== undefined) {
          links?.setOctave(takeId, before.octave);
        }
        return { status };
      }
      started.accept();
      return { status, before };
    },
  };
};
