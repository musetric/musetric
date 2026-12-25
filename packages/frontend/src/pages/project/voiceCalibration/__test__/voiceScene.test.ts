import { describe, expect, it, vi } from 'vitest';
import { type VoiceCalibrationState } from '../voiceCalibration.js';
import { getVoiceScene } from '../voiceScene.js';

vi.mock('../../../../engine/engine.js', () => ({ engine: {} }));

const state: VoiceCalibrationState = {
  step: 'ask',
  loweredDb: 0,
  listening: 'both',
  byHand: false,
};
const piece = {
  first: 0,
  last: 1,
  fromSeconds: 0,
  toSeconds: 9,
  sungSeconds: 8,
};

describe('what the window of the voice shows', () => {
  it('asks, by the voice, by hand or by other lines', () => {
    expect(getVoiceScene(state, false)).toBe('ask');
    expect(getVoiceScene({ ...state, byHand: true }, false)).toBe('hand');
    expect(getVoiceScene({ ...state, picked: piece }, false)).toBe('lines');
  });

  it('counts until the piece begins', () => {
    const singing = { ...state, step: 'singing' as const };
    expect(getVoiceScene(singing, false)).toBe('count');
    expect(getVoiceScene(singing, true)).toBe('sing');
    expect(getVoiceScene({ ...state, step: 'measuring' }, false)).toBe('sing');
  });

  it('tells a voice as loud as the singer from one the microphone cannot reach', () => {
    const done = { ...state, step: 'done' as const };
    const heard = { offsetDb: -12, addedDb: 12, raisedDb: 12 };
    expect(getVoiceScene({ ...done, heard }, false)).toBe('set');
    expect(
      getVoiceScene({ ...done, heard: { ...heard, addedDb: 6 } }, false),
    ).toBe('limit');
    expect(getVoiceScene({ ...done, heard, byHand: true }, false)).toBe(
      'heard',
    );
  });
});
