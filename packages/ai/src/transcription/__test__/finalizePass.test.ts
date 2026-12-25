import { describe, expect, it } from 'vitest';
import { buildCompaction } from '../audioCompaction.js';
import { sampleRate, type Span } from '../spectralChunker.js';
import { finalizePass } from '../transcribePipeline.js';
import { type TranscriptionWord } from '../types.js';

const seamSeconds = 2;

const wordsBetween = (from: number, to: number): TranscriptionWord[] =>
  Array.from({ length: Math.round(to - from) }, (_, index) => ({
    text: 'la',
    start: from + index,
    end: Math.min(to, from + index + 1),
  }));

describe('finalizePass', () => {
  it('keeps a line on one side of a silence taken out between windows', () => {
    const packed: Span[][] = [[[0, 20]], [[40, 60]]];
    const audio = new Float32Array(60 * sampleRate).fill(0.1);
    audio.fill(0, 20 * sampleRate, 40 * sampleRate);
    const { compacted } = buildCompaction(audio, packed, seamSeconds);

    const lines = finalizePass({
      compacted,
      packed,
      seamSeconds,
      words: [wordsBetween(16, 20), wordsBetween(0, 3)],
      replaced: [],
    });

    expect(lines.map((line) => [line.start, line.end])).toEqual([
      [expect.closeTo(15.7, 2), expect.closeTo(19.85, 2)],
      [expect.closeTo(39.7, 2), expect.closeTo(42.85, 2)],
    ]);
  });
});
