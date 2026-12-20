import { describe, expect, it } from 'vitest';
import { formatTimingTable } from '../report.js';
import { type TimingRun } from '../runs.js';
import { analyzeTiming } from './timing.js';

const rate = 48_000;
const run = (): TimingRun => ({
  sampleRate: rate,
  tempo: 1,
  startFrame: 0,
  beatFrames: [0, 24_000, 48_000],
  playhead: [],
  captured: {
    sampleRate: rate,
    samples: new Float32Array(rate),
    chunks: [[0, 0]],
  },
  take: { firstFrame: 0, samples: new Float32Array(rate) },
  latency: {
    engine: 'native',
    calibrates: true,
    sampleRate: rate,
    latencySource: 'calibrated',
    reportedOutputFrameCount: 0,
    outputFrameCount: 0,
    recordingFrameCount: 0,
    outputKind: 'unknown',
  },
  protocol: {
    engine: 'native',
    commands: 0,
    events: 0,
    playheadLines: 0,
    underruns: 0,
  },
});

describe('the timing report', () => {
  it('reports no heard clicks for silence', () => {
    const result = analyzeTiming(run());
    expect(result.heardClickCount).toBe(0);
    expect(result.take?.count).toBe(0);
    const report = formatTimingTable([result]);
    const cells = report
      .split('\n')[2]
      .split('|')
      .map((cell) => cell.trim());
    expect(cells.slice(1, 6)).toEqual([
      '1',
      '0',
      'none, 0 matched',
      'none',
      'none, 0 matched',
    ]);
    expect(report).not.toContain('NaN');
  });

  it.each(['captured', 'take'] as const)(
    'fails on non-finite %s samples',
    (which) => {
      const value = run();
      if (which === 'captured') value.captured.samples[0] = Number.NaN;
      else if (value.take) value.take.samples[0] = Number.POSITIVE_INFINITY;
      expect(() => analyzeTiming(value)).toThrow('non-finite samples');
    },
  );
});
