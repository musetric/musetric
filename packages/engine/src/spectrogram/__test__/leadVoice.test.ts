import { describe, expect, it } from 'vitest';
import { getLeadVoiceDb } from '../leadVoice.js';

describe('The loudness of the lead the tracker hears', () => {
  it('is without the gain the song is played with', () => {
    expect(getLeadVoiceDb({ leadLoudnessDb: -17, sourceGainDb: 6 })).toBe(-23);
  });

  it('is unknown until the song is measured', () => {
    expect(
      getLeadVoiceDb({ leadLoudnessDb: undefined, sourceGainDb: 6 }),
    ).toBeUndefined();
  });
});
