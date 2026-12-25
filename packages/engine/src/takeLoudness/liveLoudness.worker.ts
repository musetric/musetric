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
import { type HeardRun, latestOf } from './protocol.cross.js';
import { createTopsMeter, type TopsMeter } from './topsMeter.worker.js';

type LiveRun = {
  handle: number;
  meter: TopsMeter;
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
  tellBlocks?: number;
  latestBlocks?: number;
  onHeard: (heard: HeardRun | undefined) => void;
};

export const createLiveLoudness = (
  options: CreateLiveLoudnessOptions,
): LiveLoudness => {
  const { sampleRate, tellBlocks = 1, latestBlocks, onHeard } = options;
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
        meter: createTopsMeter(sampleRate),
        gainDb: take.gainDb,
        frameCount: 0,
        heard: { songSeconds: 0, tempo: take.tempo, lufs: [], topDb: [] },
      };
      onHeard(undefined);
    },
    hear: (chunk) => {
      if (!run) {
        return;
      }
      const { handle, meter, gainDb, frameCount, heard } = run;
      const hearFrames = (frames: Float32Array) => {
        hearLoudness(handle, frames);
        meter.hear(frames);
      };
      const { startFrame, offset, samples } = chunk;
      const chunkEnd = offset + samples.length;
      if (chunkEnd <= frameCount) {
        return;
      }
      if (offset > frameCount) {
        hearFrames(new Float32Array(offset - frameCount));
      }
      hearFrames(samples.subarray(Math.max(0, frameCount - offset)));
      run.frameCount = chunkEnd;
      const blocks = readLoudness(handle, heard.lufs.length);
      if (blocks.length >= tellBlocks) {
        const raise = (level: number) => level + gainDb;
        run.heard = {
          songSeconds: startFrame / sampleRate,
          tempo: heard.tempo,
          lufs: heard.lufs.concat(Array.from(blocks, raise)),
          topDb: heard.topDb.concat(
            meter.tops().slice(heard.topDb.length).map(raise),
          ),
        };
        onHeard(
          latestBlocks === undefined
            ? run.heard
            : latestOf(run.heard, latestBlocks),
        );
      }
    },
    end,
  };
};
