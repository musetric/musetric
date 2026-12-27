import { expect, it } from 'vitest';
import { device } from '../../__test__/processor.fixtures.js';
import { defaultSpectrogramConfig } from '../../defaultConfig.cross.js';
import { trackPitch } from '../../pitchTrack.js';

const { sampleRate } = defaultSpectrogramConfig;
const noteSeconds = 0.8;
const heldSeconds = { from: 0.2, to: 0.6 };

type Voice = {
  harmonics: readonly number[];
  breath: number;
};

const fullVoice: Voice = {
  harmonics: Array.from({ length: 8 }, (_, index) => 1 / (index + 1)),
  breath: 0,
};
const breathyVoice: Voice = {
  harmonics: [0.35, 1, 0.01, 0.01, 0.01, 0.005],
  breath: 0.3,
};

const createNoise = (): (() => number) => {
  let state = 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 31 - 1;
  };
};

const sing = (frequencies: readonly number[], voice: Voice): Float32Array => {
  const noise = createNoise();
  const samples = new Float32Array(
    frequencies.length * noteSeconds * sampleRate,
  );
  let phase = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const seconds = index / sampleRate;
    const note = Math.floor(seconds / noteSeconds);
    const vibrato = 2 ** ((30 * Math.sin(2 * Math.PI * 5.5 * seconds)) / 1200);
    phase += (2 * Math.PI * frequencies[note] * vibrato) / sampleRate;
    const inNote = seconds - note * noteSeconds;
    const ramp = Math.min(1, inNote / 0.02, (noteSeconds - inNote) / 0.02);
    samples[index] = 0.1 * ramp * voice.breath * noise();
    voice.harmonics.forEach((level, order) => {
      samples[index] += 0.1 * ramp * level * Math.sin((order + 1) * phase);
    });
  }
  return samples;
};

const toMidi = (frequency: number): number =>
  Math.round(69 + 12 * Math.log2(frequency / 440));

const readNotes = async (
  frequencies: readonly number[],
  voice: Voice,
): Promise<number[]> => {
  const samples = sing(frequencies, voice);
  const { values, hopSeconds } = await trackPitch({ device, samples });
  const toFrame = (seconds: number) => Math.round(seconds / hopSeconds);
  return frequencies.map((_, note) => {
    const start = note * noteSeconds;
    const held = values
      .slice(toFrame(start + heldSeconds.from), toFrame(start + heldSeconds.to))
      .toSorted();
    return toMidi(held[held.length >> 1]);
  });
};

it('reads the notes on both sides of C6 in their own octave', async () => {
  const frequencies = [262, 440, 880, 1047, 1109, 1175, 1319, 1480, 1661];
  expect(await readNotes(frequencies, fullVoice)).toEqual(
    frequencies.map(toMidi),
  );
});

it('reads a breathy note with a loud second harmonic in its own octave', async () => {
  const frequencies = [554, 587, 622, 659, 698, 740, 784, 831];
  expect(await readNotes(frequencies, breathyVoice)).toEqual(
    frequencies.map(toMidi),
  );
});
