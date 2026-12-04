import { type ProjectAudio } from './audio.worker.js';
import { type HostedTakeStart } from './protocol.cross.js';
import { readLivePacket } from './recordingStream.worker.js';
import { createTakePages, type TakePages } from './takePages.worker.js';

export type HostedTakes = {
  follow: (start: HostedTakeStart) => void;
  receive: (packet: ArrayBuffer) => void;
  clear: () => void;
};

export const createHostedTakes = (
  audio: Pick<ProjectAudio, 'patchLiveTake'>,
): HostedTakes => {
  let followed: { start: HostedTakeStart; pages: TakePages } | undefined =
    undefined;

  return {
    follow: (start) => {
      followed = { start, pages: createTakePages(start.sampleRate) };
    },
    receive: (packet) => {
      const { takeId, chunk } = readLivePacket(packet);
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
    clear: () => {
      followed = undefined;
    },
  };
};
