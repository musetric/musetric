import { type VoiceStretch } from '@musetric/engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readVoiceBars } from '../voiceBars.js';

type Song = {
  wave: { stepSeconds: number; peaks: Float32Array } | undefined;
  state: {
    loopTryPhase?: 'writing';
    judgedVoice?: { stretches: VoiceStretch[] };
  };
};
const song = vi.hoisted<Song>(() => ({ wave: undefined, state: {} }));
vi.mock('../../../../engine/engine.js', () => ({
  engine: {
    project: { voiceWave: { read: () => song.wave } },
    store: { get: () => song.state },
  },
}));

const piece = { from: 2, to: 4 };

const sing = (from: number, to: number, peak: number) => {
  song.wave?.peaks.fill(peak, from * 10, to * 10);
};

beforeEach(() => {
  song.wave = { stepSeconds: 0.1, peaks: new Float32Array(60) };
  song.state = {};
});

describe('the wave of the voice in the bar of a loop', () => {
  it('is not there before the wave is read, nor where nothing is sung', () => {
    sing(0, 1, 0.5);
    expect(readVoiceBars(piece)).toBeUndefined();
    song.wave = undefined;
    expect(readVoiceBars(piece)).toBeUndefined();
  });

  it('has the loudest step of a bar and the closeness at its middle', () => {
    sing(2, 3, 0.25);
    sing(3, 4, 0.5);
    song.state.judgedVoice = {
      stretches: [
        { start: 2, end: 3, closeness: 'far' },
        { start: 3, end: 4, closeness: 'near' },
      ],
    };
    const bars = readVoiceBars(piece);
    expect(bars?.read(2.2, 2.4)).toEqual({ peak: 0.25, closeness: 'far' });
    expect(bars?.read(2.8, 3.4)).toEqual({ peak: 0.5, closeness: 'near' });
    expect(bars?.sungTo).toBe(Infinity);
  });

  it('has one scale for the whole song', () => {
    sing(0, 1, 0.75);
    sing(2, 3, 0.25);
    expect(readVoiceBars(piece)?.loudest).toBe(0.75);
  });

  it('ends at the voice while a try is sung', () => {
    song.state.loopTryPhase = 'writing';
    sing(2, 3, 0.25);
    expect(readVoiceBars(piece)?.sungTo).toBeCloseTo(3);
  });
});
