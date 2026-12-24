import {
  hearSingerPages,
  hearTakePages,
  type SongStretch,
  type SungWithSinger,
} from './sungPages.worker.js';
import { type TakePiece, takePieceStepSeconds } from './takePiece.cross.js';

const pieceSeconds = 2.6;
const leadInSeconds = 0.6;
const searchedSeconds = 30;
const startReachSeconds = 0.4;
const leastTogether = 0.08;
const pauseLevel = 0.02;

const toSteps = (seconds: number) => Math.round(seconds / takePieceStepSeconds);

type Levels = {
  add: (songFrame: number, tempo: number, samples: Float32Array) => void;
  read: () => number[];
};

const createLevels = (stretch: SongStretch, stepFrames: number): Levels => {
  const { startFrame, endFrame } = stretch;
  const count = Math.ceil((endFrame - startFrame) / stepFrames);
  const energy = new Float64Array(count);
  return {
    add: (songFrame, tempo, samples) => {
      for (let index = 0; index < samples.length; index += 1) {
        const frame = songFrame + index * tempo - startFrame;
        if (frame >= 0 && frame < endFrame - startFrame) {
          energy[Math.floor(frame / stepFrames)] +=
            samples[index] * samples[index] * tempo;
        }
      }
    },
    read: () => {
      const levels = Array.from(energy, Math.sqrt);
      const loudest = Math.max(...levels) || 1;
      return levels.map((level) => level / loudest);
    },
  };
};

const getSearched = (sung: SungWithSinger): SongStretch => {
  const { sources, sampleRate } = sung;
  const ends = sources.map(
    (source) => source.songStartFrame + source.frameCount * source.tempo,
  );
  const lastFrame = Math.max(...ends);
  const firstFrame = Math.min(...sources.map((one) => one.songStartFrame));
  const leadInFrameCount = leadInSeconds * sampleRate;
  return {
    startFrame: Math.max(
      0,
      Math.round(
        Math.max(firstFrame, lastFrame - searchedSeconds * sampleRate) -
          leadInFrameCount,
      ),
    ),
    endFrame: Math.round(lastFrame + leadInFrameCount),
  };
};

const hearLevels = async (
  sung: SungWithSinger,
  searched: SongStretch,
  hearPages: typeof hearTakePages,
  signal: AbortSignal,
) => {
  const stepFrames = takePieceStepSeconds * sung.sampleRate;
  const levels = createLevels(searched, stepFrames);
  await hearPages(sung, searched, levels.add, signal);
  return levels.read();
};

const findPause = (singer: number[], start: number) => {
  const reach = toSteps(startReachSeconds);
  const leadIn = toSteps(leadInSeconds);
  const first = Math.max(leadIn, start - reach);
  const last = singer.length - toSteps(pieceSeconds) - leadIn;
  const near = singer.slice(first, Math.min(last, start + reach) + 1);
  const quiet = Math.min(...near) + pauseLevel;
  const pauses = near.flatMap((level, index) =>
    level <= quiet ? [first + index] : [],
  );
  return pauses.reduce(
    (closest, at) =>
      Math.abs(at - start) < Math.abs(closest - start) ? at : closest,
    pauses[0],
  );
};

const findStart = (singer: number[], take: number[]): number | undefined => {
  const length = toSteps(pieceSeconds);
  const leadIn = toSteps(leadInSeconds);
  const together = singer.map((level, index) => Math.min(level, take[index]));
  let sum = 0;
  let most = leastTogether * length;
  let start: number | undefined = undefined;
  for (const [index, level] of together.entries()) {
    sum += level - (together[index - length] ?? 0);
    const from = index - length + 1;
    if (from >= leadIn && index + leadIn < together.length && sum > most) {
      most = sum;
      start = from;
    }
  }
  return start === undefined ? undefined : findPause(singer, start);
};

export const readTakePiece = async (
  sung: SungWithSinger,
  signal: AbortSignal,
): Promise<TakePiece | undefined> => {
  if (sung.sources.length === 0) {
    return undefined;
  }
  const searched = getSearched(sung);
  const take = await hearLevels(sung, searched, hearTakePages, signal);
  const singer = await hearLevels(sung, searched, hearSingerPages, signal);
  const start = findStart(singer, take);
  if (start === undefined) {
    return undefined;
  }
  const leadIn = toSteps(leadInSeconds);
  const from = start - leadIn;
  const to = start + toSteps(pieceSeconds) + leadIn;
  const toFrames = (steps: number) =>
    Math.round(steps * takePieceStepSeconds * sung.sampleRate);
  return {
    startFrame: searched.startFrame + toFrames(start),
    frameCount: toFrames(toSteps(pieceSeconds)),
    leadInFrameCount: toFrames(leadIn),
    singer: singer.slice(from, to),
    take: take.slice(from, to),
  };
};
