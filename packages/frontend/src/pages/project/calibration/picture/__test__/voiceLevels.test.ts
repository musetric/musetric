import { type TakePiece, takePieceStepSeconds } from '@musetric/engine';
import { describe, expect, it } from 'vitest';
import { createVoiceLevels } from '../voiceLevels.js';

const sampleRate = 48_000;
const toSteps = (seconds: number) => Math.round(seconds / takePieceStepSeconds);

const leadInSeconds = 0.6;
const songSeconds = 2.6;
const word = { from: 2, to: 2.3 };

const levels = Array.from(
  { length: toSteps(songSeconds + 2 * leadInSeconds) },
  (_, index) => {
    const seconds = (index + 0.5) * takePieceStepSeconds;
    return seconds > word.from && seconds < word.to ? 1 : 0;
  },
);

const piece: TakePiece = {
  startFrame: 10 * sampleRate,
  frameCount: songSeconds * sampleRate,
  leadInFrameCount: leadInSeconds * sampleRate,
  singer: levels,
  take: levels,
};

describe('the levels of the last take', () => {
  const voices = createVoiceLevels(piece, sampleRate);

  it('rest where the singer sings', () => {
    expect(voices.restSeconds).toBeGreaterThan(word.from - 0.38);
    expect(voices.restSeconds).toBeLessThan(word.to + 0.38);
  });

  it('lie at the place of the song', () => {
    expect(voices.toSeconds(piece.startFrame)).toBeCloseTo(leadInSeconds);
    expect(voices.singer(2.15)).toBeCloseTo(1);
    expect(voices.singer(1)).toBe(0);
  });

  it('change smoothly between two steps and are still outside', () => {
    const edge = Array.from({ length: 20 }, (_, index) =>
      voices.you(word.from - 0.05 + index * 0.005),
    );
    const steps = edge.slice(1).map((level, index) => level - edge[index]);
    expect(Math.max(...steps)).toBeLessThan(0.2);
    expect(voices.you(-1)).toBe(0);
    expect(voices.you(99)).toBe(0);
  });
});
