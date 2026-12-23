import { type PitchTrack } from '@musetric/spectrogram';
import { describe, expect, it } from 'vitest';
import { measureVoiceRange } from '../voiceRange.js';

const sampleRate = 48_000;
const hop = 240;

const trackOf = (values: number[]): PitchTrack => ({
  hopSeconds: hop / sampleRate,
  firstFrame: 0,
  values: Float32Array.from(values),
  confidence: Float32Array.from(values, (value) => (value > 0 ? 1 : 0)),
});

const measure = (values: number[]) =>
  measureVoiceRange({
    samples: new Float32Array(values.length * hop),
    sampleRate,
    track: trackOf(values),
  });

describe('the pitch line kept with a song', () => {
  it('holds the pitch of the tracker every 10 ms, in whole cents', () => {
    const { line, pitch } = measure([0, 0, 440, 441, 445, 0, 220, 220, 0]);

    expect(line).toEqual([0, 6900, 6920, 5700, 0]);
    expect(pitch).toEqual({ minFrequency: 220, maxFrequency: 445 });
  });

  it('is there for a song without a voice', () => {
    expect(measure([0, 0, 0, 0])).toMatchObject({ line: [0, 0] });
  });
});
