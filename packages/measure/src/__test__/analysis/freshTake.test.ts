import { describe, expect, it } from 'vitest';
import { readFreshTake } from '../freshTake.js';

const rate = 8000;
type Piece = { firstFrame: number; frameCount: number; tempo: number };

const snapshot = (pieces: Piece[], pcm: Int16Array, sampleRate = rate) => {
  const header = new TextEncoder().encode(
    JSON.stringify({ sampleRate, pieces }),
  );
  const buffer = new ArrayBuffer(4 + header.length + pcm.length * 2);
  const view = new DataView(buffer);
  view.setUint32(0, header.length, true);
  new Uint8Array(buffer, 4, header.length).set(header);
  pcm.forEach((sample, index) =>
    view.setInt16(4 + header.length + index * 2, sample, true),
  );
  return buffer;
};

describe('fresh take snapshot', () => {
  it.each([1, 0.75])(
    'detects a click crossing pieces at tempo %s without returning PCM',
    (tempo) => {
      const samples = new Int16Array(rate);
      for (let i = 0; i < 400; i += 1) {
        samples[1000 + i] = Math.round(
          20000 *
            Math.sin((2 * Math.PI * 880 * i) / rate) *
            Math.exp(-i / (rate * 0.015)),
        );
      }
      const split = 1101;
      const pieces = [
        { firstFrame: 2000, frameCount: split, tempo },
        {
          firstFrame: Math.round(2000 + split * tempo),
          frameCount: rate - split,
          tempo,
        },
      ];
      const result = readFreshTake(snapshot(pieces, samples), rate, tempo);
      if (!result) throw new Error('The test snapshot exceeds the budget');
      expect(result.clicks).toEqual([1001]);
      expect(result.firstFrame + result.clicks[0] * result.tempo).toBe(
        2000 + 1001 * tempo,
      );
      expect(JSON.stringify(result)).not.toContain('samples');
      expect(result.detector.version).toBe(1);
    },
  );

  it('rejects truncated, overlapping, wrong-rate and excessive snapshots', () => {
    const piece = { firstFrame: 0, frameCount: 400, tempo: 1 };
    const valid = snapshot([piece], new Int16Array(400));
    expect(() => readFreshTake(valid.slice(0, -1), rate, 1)).toThrow(
      'snapshot is invalid',
    );
    expect(() => readFreshTake(valid, 48000, 1)).toThrow('snapshot is invalid');
    expect(() => readFreshTake(valid, rate, 0.75)).toThrow(
      'snapshot is invalid',
    );
    expect(() => readFreshTake(new ArrayBuffer(3), rate, 1)).toThrow(
      'snapshot is invalid',
    );
    expect(() =>
      readFreshTake(
        snapshot([piece, { ...piece, firstFrame: 399 }], new Int16Array(800)),
        rate,
        1,
      ),
    ).toThrow('snapshot is invalid');
    expect(() =>
      readFreshTake(
        snapshot(
          [{ ...piece, frameCount: rate * 31 }],
          new Int16Array(rate * 31),
        ),
        rate,
        1,
      ),
    ).toThrow('snapshot is invalid');
    expect(() =>
      readFreshTake(
        snapshot(
          [
            { firstFrame: 0, frameCount: 1, tempo: 2 },
            { firstFrame: 3, frameCount: 1, tempo: 2 },
          ],
          new Int16Array(2),
        ),
        rate,
        2,
      ),
    ).toThrow('snapshot is invalid');
    expect(() =>
      readFreshTake(
        snapshot(
          [
            { firstFrame: 2000, frameCount: 1101, tempo: 0.75 },
            { firstFrame: 2825, frameCount: 1, tempo: 0.75 },
          ],
          new Int16Array(1102),
        ),
        rate,
        0.75,
      ),
    ).toThrow('snapshot is invalid');
  });

  it('refuses the additional metric above its sample budget', () => {
    const count = 1_048_577;
    const value = snapshot(
      [{ firstFrame: 0, frameCount: count, tempo: 1 }],
      new Int16Array(count),
      48000,
    );
    expect(readFreshTake(value, 48000, 1)).toBeUndefined();
  });
});
