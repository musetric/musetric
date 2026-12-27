import { describe, expect, it } from 'vitest';
import { device } from '../../__test__/processor.fixtures.js';
import { defaultSpectrogramConfig } from '../../defaultConfig.cross.js';
import { trackPitch } from '../../pitchTrack.js';

const { sampleRate } = defaultSpectrogramConfig;
const framesPerSecond = 200;
const voiceAmplitude = 0.2;
const voiceDb = -15;

type Tone = {
  from: number;
  to: number;
  frequency: number;
  levelDb: (seconds: number) => number;
};

const createTones = (seconds: number, tones: readonly Tone[]): Float32Array => {
  const samples = new Float32Array(seconds * sampleRate);
  for (const { from, to, frequency, levelDb } of tones) {
    const start = Math.round(from * sampleRate);
    const end = Math.round(to * sampleRate);
    for (let index = start; index < end; index += 1) {
      const time = (index - start) / sampleRate;
      const ramp = Math.min(1, (index - start) / 480, (end - index) / 480);
      const level = voiceAmplitude * ramp * 10 ** (levelDb(time) / 20);
      for (let harmonic = 1; harmonic <= 10; harmonic += 1) {
        const phase = 2 * Math.PI * frequency * harmonic * time;
        samples[index] += (level * Math.sin(phase)) / harmonic;
      }
    }
  }
  return samples;
};

const readLine = async (
  samples: Float32Array,
  heardDb: number | undefined,
): Promise<number[]> => {
  const track = await trackPitch({ device, samples, voiceDb: heardDb });
  return Array.from(track.values);
};

const countVoiced = (line: number[], from: number, to: number): number =>
  line
    .slice(from * framesPerSecond, to * framesPerSecond)
    .filter((value) => value > 0).length;

describe('pitch line under a leak', () => {
  it('leaves out a piece that never comes near the voice', async () => {
    const samples = createTones(5, [
      { from: 0.5, to: 1.5, frequency: 220, levelDb: () => 0 },
      { from: 2, to: 3, frequency: 330, levelDb: () => -25 },
      { from: 3.5, to: 4.5, frequency: 262, levelDb: () => 0 },
    ]);
    const unknown = await readLine(samples, undefined);
    const known = await readLine(samples, voiceDb);
    expect(countVoiced(unknown, 2.1, 2.9)).toBeGreaterThan(150);
    expect(countVoiced(known, 1.7, 3.3)).toBe(0);
    expect(countVoiced(known, 0.6, 1.4)).toBe(160);
    expect(countVoiced(known, 3.6, 4.4)).toBe(160);
  });

  it('keeps the quiet end of a sung note', async () => {
    const samples = createTones(3, [
      { from: 0.5, to: 1.9, frequency: 220, levelDb: (time) => -20 * time },
    ]);
    const line = await readLine(samples, voiceDb);
    expect(countVoiced(line, 0.6, 1.8)).toBe(240);
  });

  it('stays with one of two voices that take turns in strength', async () => {
    const sway = (time: number) => 3 * Math.sin(2 * Math.PI * 4 * time);
    const samples = createTones(4, [
      { from: 0.5, to: 3.5, frequency: 262, levelDb: sway },
      { from: 0.5, to: 3.5, frequency: 330, levelDb: (time) => -sway(time) },
    ]);
    const line = await readLine(samples, voiceDb);
    const leaps = line.filter((value, index) => {
      const previous = line[index - 1] ?? 0;
      return (
        value > 0 &&
        previous > 0 &&
        Math.abs(1200 * Math.log2(value / previous)) > 150
      );
    });
    expect(leaps).toEqual([]);
  });
});
