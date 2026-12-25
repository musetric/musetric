import { type TakePiece, takePieceStepSeconds } from '@musetric/engine';

const shownSeconds = 0.76;

const smooth = (levels: number[]): number[] =>
  levels.map(
    (level, index) =>
      (2 * level + (levels[index - 1] ?? 0) + (levels[index + 1] ?? 0)) / 4,
  );

export type LevelAt = (seconds: number) => number;

const createLevelAt = (given: number[]): LevelAt => {
  const levels = smooth(given);
  return (seconds) => {
    const at = seconds / takePieceStepSeconds - 0.5;
    const index = Math.floor(at);
    const from = levels[index] ?? 0;
    return from + ((levels[index + 1] ?? 0) - from) * (at - index);
  };
};

const findLiveliest = (piece: TakePiece, sampleRate: number): number => {
  const { singer, leadInFrameCount, frameCount } = piece;
  const toSteps = (seconds: number) =>
    Math.round(seconds / takePieceStepSeconds);
  const shown = toSteps(shownSeconds);
  const first = toSteps(leadInFrameCount / sampleRate);
  const last = first + toSteps(frameCount / sampleRate) - shown;
  const getChange = (start: number) =>
    singer
      .slice(start, start + shown)
      .reduce(
        (sum, level, index, levels) =>
          sum + Math.abs(level - (levels[index - 1] ?? level)),
        0,
      );
  const starts = Array.from(
    { length: Math.max(1, last - first + 1) },
    (_, index) => first + index,
  );
  const liveliest = starts.reduce(
    (best, start) => {
      const change = getChange(start);
      return change > best.change ? { start, change } : best;
    },
    { start: first, change: 0 },
  );
  return (liveliest.start + shown / 2) * takePieceStepSeconds;
};

export type VoiceLevels = {
  singer: LevelAt;
  you: LevelAt;
  restSeconds: number;
  toSeconds: (songFrame: number) => number;
};

export const createVoiceLevels = (
  piece: TakePiece,
  sampleRate: number,
): VoiceLevels => {
  const firstFrame = piece.startFrame - piece.leadInFrameCount;
  return {
    singer: createLevelAt(piece.singer),
    you: createLevelAt(piece.take),
    restSeconds: findLiveliest(piece, sampleRate),
    toSeconds: (songFrame) => (songFrame - firstFrame) / sampleRate,
  };
};
