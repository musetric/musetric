import { describe, expect, it } from 'vitest';
import { formatTimingTable } from '../report.js';
import { type TimingRun, timingRunSchema } from '../runs.js';
import { takeSource } from '../take.js';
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

  it('classifies the pieces actually read, including an empty or mixed take', () => {
    expect(takeSource([])).toBe('unknown');
    expect(takeSource([{ songReachesMicrophone: false }])).toBe('saved');
    expect(
      takeSource([
        { songReachesMicrophone: false },
        { songReachesMicrophone: true },
      ]),
    ).toBe('possiblyCleaned');
  });

  it.each(['saved', 'possiblyCleaned', 'unknown'] as const)(
    'keeps the visible diagnostic but only reports placement for %s',
    (source) => {
      const value = run();
      if (!value.take) throw new Error('The test needs a take');
      value.take.source = source;
      for (let index = 0; index < rate * 0.05; index += 1) {
        value.take.samples[24_000 + index] =
          Math.sin((2 * Math.PI * 880 * index) / rate) *
          Math.exp(-index / (rate * 0.015));
      }
      const result = analyzeTiming(value);
      expect(result.take?.count).toBe(1);
      const cells = formatTimingTable([result])
        .split('\n')[2]
        .split('|')
        .map((cell) => cell.trim());
      expect(cells[5]).toContain('1 matched');
      if (source === 'saved') expect(cells[6]).toContain('1 matched');
      else expect(cells[6]).toContain('not measured');
      const over = analyzeTiming({ ...value, over: true });
      expect(over.take).toEqual(result.take);
      const overCells = formatTimingTable([over])
        .split('\n')[2]
        .split('|')
        .map((cell) => cell.trim());
      expect(overCells[5]).toBe(cells[5]);
      expect(overCells[6]).toBe('not measured: overlaps an earlier take');
      expect(overCells[7]).toContain('over an earlier take');
    },
  );

  it('does not treat a legacy reanalysis without source metadata as placement', () => {
    const value = run();
    if (!value.take) throw new Error('The test needs a take');
    const encoded = Buffer.from(value.take.samples.buffer).toString('base64');
    const parsed = timingRunSchema.parse({
      ...value,
      captured: { ...value.captured, samples: encoded },
      take: { ...value.take, samples: encoded },
    });
    expect(parsed.take?.source).toBeUndefined();
    const report = formatTimingTable([analyzeTiming(parsed)]);
    expect(report).toContain('not measured: the take source is unknown');
  });
});
