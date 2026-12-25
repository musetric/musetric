import { type ProjectAudio } from './audio.worker.js';
import {
  type EngineProjectInboundMethods,
  type EngineProjectOutboundMethods,
} from './protocol.cross.js';
import { createSongLevels } from './songLevels.worker.js';
import { hearSingerPages, type Singer } from './sungPages.worker.js';

type LeadLevelRequest = Parameters<
  EngineProjectOutboundMethods['readLeadLevel']
>[0];

const readLevel = async (
  singer: Singer,
  request: LeadLevelRequest,
  sampleRate: number,
  signal: AbortSignal,
): Promise<Float32Array<ArrayBuffer>> => {
  const { span, stepSeconds } = request;
  const stretch = {
    startFrame: Math.round(span.start * sampleRate),
    endFrame: Math.round(span.end * sampleRate),
  };
  const levels = createSongLevels(stretch, stepSeconds * sampleRate);
  await hearSingerPages(singer, stretch, levels.add, signal);
  return levels.read();
};

export type CreateSoundReadsOptions = {
  sampleRate: number;
  audio: Pick<ProjectAudio, 'getSinger' | 'readTakePiece'>;
  getSignal: () => AbortSignal;
  answer: Pick<EngineProjectInboundMethods, 'takePieceRead' | 'leadLevelRead'>;
};

export type SoundReads = Pick<
  EngineProjectOutboundMethods,
  'readTakePiece' | 'readLeadLevel'
>;

export const createSoundReads = (
  options: CreateSoundReadsOptions,
): SoundReads => {
  const { sampleRate, audio, getSignal, answer } = options;

  const settle = async <Value>(
    what: string,
    read: (signal: AbortSignal) => Promise<Value | undefined>,
  ): Promise<Value | undefined> => {
    const signal = getSignal();
    try {
      return await read(signal);
    } catch (error) {
      if (!signal.aborted) {
        console.error(`Failed to read ${what}`, error);
      }
      return undefined;
    }
  };

  return {
    readTakePiece: (message) => {
      const { readId, takeId } = message;
      void settle('a piece of a take', async () =>
        audio.readTakePiece(takeId),
      ).then((piece) => {
        answer.takePieceRead({ readId, piece });
      });
    },
    readLeadLevel: (message) => {
      const { readId } = message;
      const singer = audio.getSinger();
      void settle(
        'the level of the lead',
        async (signal) =>
          singer && readLevel(singer, message, sampleRate, signal),
      ).then((level) => {
        answer.leadLevelRead({ readId, level });
      });
    },
  };
};
