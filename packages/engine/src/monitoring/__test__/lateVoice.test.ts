import { describe, expect, it } from 'vitest';
import { createLateVoiceReader } from '../lateVoice.js';

const createReader = () => {
  const read = createLateVoiceReader(48_000);
  return (
    outputLatencyFrameCount: number,
    outputCorrectionFrameCount?: number,
    latencyDevicePairKey = 'microphone|headphones',
  ) =>
    read({
      latencyDevicePairKey,
      outputLatencyFrameCount,
      outputLatencyFloorFrameCount: 9600,
      outputCorrectionFrameCount,
    });
};

describe('how late a voice would come at least', () => {
  it('is not known without a calibration or before the output runs', () => {
    expect(createReader()(4800)).toBeUndefined();
    expect(createReader()(0, 2760)).toBeUndefined();
  });

  it('is told only past the limit of a phone', () => {
    expect(createReader()(1440, 1440)).toBeUndefined();
    expect(createReader()(1536, 1440)).toBe(62);
  });

  it('stays at the smallest delay while the reported one wanders', () => {
    const read = createReader();
    const told = [1540, 1520, 1552, 1530, 1584].map((reported) =>
      read(reported, 2736),
    );
    expect(told).toEqual([89, 88, 88, 88, 88]);
  });

  it('starts again with a calibration, other devices or a started output', () => {
    const read = createReader();
    expect(read(1520, 2736)).toBe(88);
    expect(read(1584, 2832)).toBe(92);
    expect(read(1536, 2832)).toBe(91);
    expect(read(1584, 2832, 'microphone|speakers')).toBe(92);
    expect(read(1536, 2832, 'microphone|speakers')).toBe(91);
    expect(read(0, 2832, 'microphone|speakers')).toBeUndefined();
    expect(read(1584, 2832, 'microphone|speakers')).toBe(92);
  });
});
