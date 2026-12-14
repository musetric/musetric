import { describe, expect, it } from 'vitest';
import { getLateVoiceMs } from '../lateVoice.js';

const lateMs = (
  outputLatencyFrameCount: number,
  outputCorrectionFrameCount?: number,
) =>
  getLateVoiceMs(
    {
      outputLatencyFrameCount,
      outputLatencyFloorFrameCount: 9600,
      outputCorrectionFrameCount,
    },
    48_000,
  );

describe('how late a voice would come at least', () => {
  it('adds what the calibration found to what the output reports', () => {
    expect(lateMs(1536, 2760)).toBe(89);
  });

  it('is not known without a calibration', () => {
    expect(lateMs(4800)).toBeUndefined();
  });

  it('is told only beyond the 30 ms a singer can bear', () => {
    expect(lateMs(1347, 93)).toBeUndefined();
    expect(lateMs(1347, 140)).toBeUndefined();
    expect(lateMs(1347, 141)).toBe(31);
  });
});
