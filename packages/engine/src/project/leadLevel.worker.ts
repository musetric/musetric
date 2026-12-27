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

export type CreateLeadLevelReadOptions = {
  sampleRate: number;
  audio: Pick<ProjectAudio, 'getSinger'>;
  getSignal: () => AbortSignal;
  answer: EngineProjectInboundMethods['leadLevelRead'];
};

export const createLeadLevelRead = (
  options: CreateLeadLevelReadOptions,
): EngineProjectOutboundMethods['readLeadLevel'] => {
  const { sampleRate, audio, getSignal, answer } = options;

  const read = async (request: LeadLevelRequest) => {
    const singer = audio.getSinger();
    const signal = getSignal();
    try {
      return singer && (await readLevel(singer, request, sampleRate, signal));
    } catch (error) {
      if (!signal.aborted) {
        console.error('Failed to read the level of the lead', error);
      }
      return undefined;
    }
  };

  return (message) => {
    const { readId } = message;
    void read(message).then((level) => {
      answer({ readId, level });
    });
  };
};
