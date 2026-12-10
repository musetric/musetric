import { type LiveTakeChunk } from '../player/protocol.cross.js';
import { type ProjectAudio } from './audio.worker.js';
import { type HostedTakeStart } from './protocol.cross.js';
import { createTakePages, type TakePages } from './takePages.worker.js';

export type HostedTakes = {
  follow: (start: HostedTakeStart) => void;
  receive: (takeId: string, chunk: LiveTakeChunk) => void;
  move: (takeId: string, startFrame: number, shift: number) => void;
  clear: () => void;
};

export const createHostedTakes = (
  audio: Pick<ProjectAudio, 'patchLiveTake'>,
): HostedTakes => {
  let followed: { start: HostedTakeStart; pages: TakePages } | undefined =
    undefined;

  return {
    follow: (start) => {
      followed = {
        start,
        pages: createTakePages(start.sampleRate, start.tempo),
      };
    },
    receive: (takeId, chunk) => {
      if (followed?.start.takeId !== takeId) {
        return;
      }
      const { start, pages } = followed;
      pages.push(chunk);
      audio.patchLiveTake(chunk, {
        takeId,
        tempo: start.tempo,
        transpose: start.transpose,
        octave: start.octave,
        runs: pages.runs(),
        read: pages.read,
      });
    },
    move: (takeId, startFrame, shift) => {
      if (followed?.start.takeId === takeId) {
        followed.pages.move(startFrame, shift);
      }
    },
    clear: () => {
      followed = undefined;
    },
  };
};
