import {
  finishLoudness,
  hearLoudness,
  openLoudness,
  readLoudness,
} from '@musetric/dsp/capture';
import {
  type LiveTakeChunk,
  type LiveTakeStart,
} from '../player/protocol.cross.js';
import { type HeardRun } from './protocol.cross.js';

type LiveRun = {
  handle: number;
  gainDb: number;
  frameCount: number;
  heard: HeardRun;
};

export type LiveLoudness = {
  begin: (take: LiveTakeStart) => void;
  hear: (chunk: LiveTakeChunk) => void;
  end: () => void;
};

export type CreateLiveLoudnessOptions = {
  sampleRate: number;
  onHeard: (heard: HeardRun | undefined) => void;
};

export const createLiveLoudness = (
  options: CreateLiveLoudnessOptions,
): LiveLoudness => {
  const { sampleRate, onHeard } = options;
  let run: LiveRun | undefined = undefined;

  const end = () => {
    if (run) {
      finishLoudness(run.handle);
      run = undefined;
    }
  };

  return {
    begin: (take) => {
      end();
      run = {
        handle: openLoudness(sampleRate),
        gainDb: take.gainDb,
        frameCount: 0,
        heard: { songSeconds: 0, tempo: take.tempo, lufs: [] },
      };
      onHeard(undefined);
    },
    hear: (chunk) => {
      if (!run) {
        return;
      }
      const { handle, gainDb, frameCount, heard } = run;
      const { startFrame, offset, samples } = chunk;
      const chunkEnd = offset + samples.length;
      if (chunkEnd <= frameCount) {
        return;
      }
      if (offset > frameCount) {
        hearLoudness(handle, new Float32Array(offset - frameCount));
      }
      hearLoudness(handle, samples.subarray(Math.max(0, frameCount - offset)));
      run.frameCount = chunkEnd;
      const blocks = readLoudness(handle, heard.lufs.length);
      if (blocks.length > 0) {
        run.heard = {
          songSeconds: startFrame / sampleRate,
          tempo: heard.tempo,
          lufs: heard.lufs.concat(
            Array.from(blocks, (level) => level + gainDb),
          ),
        };
        onHeard(run.heard);
      }
    },
    end,
  };
};
