import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@musetric/dsp/capture';
import { describe, expect, it } from 'vitest';
import { createLiveLoudness } from '../liveLoudness.worker.js';
import { type HeardRun } from '../protocol.cross.js';

const sampleRate = 10_000;
const blockFrames = 1000;

const take = {
  takeId: 'take',
  tempo: 0.5,
  transpose: 0,
  octave: 0,
  gainDb: 6,
};

const tone = (frameCount: number) =>
  Float32Array.from(
    { length: frameCount },
    (_, frame) => 0.1 * Math.sin((2 * Math.PI * 1000 * frame) / sampleRate),
  );

const createStage = () => {
  initSync({
    module: readFileSync(
      createRequire(import.meta.url).resolve('@musetric/dsp/capture.wasm'),
    ),
  });
  const told: (HeardRun | undefined)[] = [];
  const loudness = createLiveLoudness({
    sampleRate,
    onHeard: (heard) => {
      told.push(heard);
    },
  });
  const sing = (offset: number, frameCount: number) => {
    loudness.hear({ startFrame: 20_000, offset, samples: tone(frameCount) });
  };
  return { loudness, told, sing };
};

describe('the loudness of a try while it is sung', () => {
  it('grows by a block as soon as a block is sung', () => {
    const { loudness, told, sing } = createStage();
    loudness.begin(take);
    expect(told).toEqual([undefined]);
    sing(0, blockFrames - 1);
    expect(told).toHaveLength(1);
    sing(blockFrames - 1, blockFrames);
    expect(told.at(-1)).toMatchObject({ songSeconds: 2, tempo: 0.5 });
    expect(told.at(-1)?.lufs).toHaveLength(1);
    sing(blockFrames * 2 - 1, blockFrames + 1);
    const lufs = told.at(-1)?.lufs ?? [];
    expect(lufs).toHaveLength(3);
    expect(lufs[2]).toBeGreaterThan(-20);
    expect(lufs[2]).toBeLessThan(-10);
  });

  it('keeps its place when a part is lost or comes twice', () => {
    const { loudness, told, sing } = createStage();
    loudness.begin(take);
    sing(0, blockFrames);
    sing(0, blockFrames);
    expect(told.at(-1)?.lufs).toHaveLength(1);
    sing(blockFrames * 3, blockFrames);
    const lufs = told.at(-1)?.lufs ?? [];
    expect(lufs).toHaveLength(4);
    expect(lufs[2]).toBeLessThan(-60);
  });

  it('says nothing once the singing has ended', () => {
    const { loudness, told, sing } = createStage();
    loudness.begin(take);
    loudness.end();
    sing(0, blockFrames);
    expect(told).toEqual([undefined]);
  });
});
