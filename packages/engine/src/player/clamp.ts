import { type EngineRange } from '../protocol.cross.js';

export const clampToSong = (
  frameIndex: number,
  frameCount: number | undefined,
): number => Math.max(0, Math.min(frameIndex, frameCount ?? frameIndex));

export const clampToRange = (
  frameIndex: number,
  range: EngineRange | undefined,
): number =>
  range
    ? Math.min(range.toFrame - 1, Math.max(range.fromFrame, frameIndex))
    : frameIndex;
