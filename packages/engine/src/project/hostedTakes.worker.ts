import { type LiveTakeChunk } from '../player/protocol.cross.js';
import { type ProjectAudio } from './audio.worker.js';
import { type HostedTakeStart } from './protocol.cross.js';
import {
  createTakePages,
  type HeldTake,
  type TakePages,
} from './takePages.worker.js';

const heldTake = (start: HostedTakeStart, pages: TakePages): HeldTake => ({
  takeId: start.takeId,
  tempo: start.tempo,
  transpose: start.transpose,
  octave: start.octave,
  gainDb: start.gainDb,
  correctionDb: 0,
  movedFrames: 0,
  runs: pages.runs(),
  read: pages.read,
});

export type HostedTakes = {
  follow: (start: HostedTakeStart) => void;
  receive: (takeId: string, chunk: LiveTakeChunk) => void;
  move: (take: {
    takeId: string;
    run: number;
    startFrame: number;
    shift: number;
  }) => void;
  held: (takeId: string) => HeldTake | undefined;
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
      audio.patchLiveTake(chunk, heldTake(start, pages));
    },
    move: (moved) => {
      if (followed?.start.takeId === moved.takeId) {
        followed.pages.move(moved.run, moved.startFrame, moved.shift);
      }
    },
    held: (takeId) =>
      followed?.start.takeId === takeId
        ? heldTake(followed.start, followed.pages)
        : undefined,
    clear: () => {
      followed = undefined;
    },
  };
};
