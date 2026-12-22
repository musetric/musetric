import { describe, expect, it } from 'vitest';
import { timingSummary } from '../driver/timingSummary.js';
import { clickDetector } from '../dsp/clicks.js';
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
  it('reports why Stop was not measured without saving captured samples', () => {
    const value = run();
    expect(timingSummary(value, analyzeTiming(value)).stopStatus).toBe(
      'capture-unavailable',
    );
    const withStop = (length: number, stopEpochMs: number): TimingRun => ({
      ...value,
      stop: {
        stopEpochMs,
        captured: {
          sampleRate: rate,
          samples: new Float32Array(length),
          chunks: [[0, 0]],
        },
      },
    });
    for (const [testRun, expected] of [
      [withStop(rate * 2, 0), 'no-playing-capture'],
      [withStop(rate * 1.2, 1000), 'short-tail'],
      [withStop(rate * 2, 1000), 'level-unresolved'],
    ] as const) {
      const summary = timingSummary(testRun, analyzeTiming(testRun));
      expect(summary.stopStatus).toBe(expected);
      expect(JSON.stringify(summary)).not.toContain('samples');
    }
    const result = analyzeTiming(value);
    const missing = timingSummary(value, {
      ...result,
      stopToSilence: { unmeasured: 'PRIVATE-MARKER', reason: 'no-silence' },
    });
    expect(missing).toMatchObject({ stopStatus: 'no-silence' });
    expect(JSON.stringify(missing)).not.toContain('PRIVATE-MARKER');
    const measured = timingSummary(value, {
      ...result,
      stopToSilence: { ms: 25, floorBelowDb: 20 },
    });
    expect(measured).toMatchObject({
      stopStatus: 'measured',
      stopToSilenceMs: 25,
    });
  });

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

  it.each([1, 0.75])(
    'rematches persisted fresh indices at tempo %s without PCM',
    (tempo) => {
      const value = run();
      value.tempo = tempo;
      value.fresh = {
        sampleRate: rate,
        firstFrame: 0,
        frameCount: 48_001,
        tempo,
        clicks: [0, 24_000 / tempo],
        detector: clickDetector,
      };
      const encoded = Buffer.from(value.captured.samples.buffer).toString(
        'base64',
      );
      const parsed = timingRunSchema.parse({
        ...value,
        captured: { ...value.captured, samples: encoded },
        take: { ...value.take, samples: encoded },
      });
      const result = analyzeTiming(parsed);
      expect(result.fresh?.errors).toEqual([0, 0]);
      const report = formatTimingTable([result]);
      expect(report).toContain('2 matched (saved pre-clean)');
      expect(report).toContain('Reanalysis rematches those indices');
      expect(JSON.stringify(parsed.fresh)).not.toContain('samples');
      expect(
        formatTimingTable([analyzeTiming({ ...parsed, over: true })]),
      ).toContain('not measured: overlaps an earlier take');
      expect(() => analyzeTiming({ ...parsed, sampleRate: 44100 })).toThrow(
        'coordinates do not match',
      );
    },
  );

  it('shows a single fresh placement outlier outside the percentile range', () => {
    const value = run();
    value.beatFrames = Array.from({ length: 20 }, (_, index) => index * 24_000);
    value.fresh = {
      sampleRate: rate,
      firstFrame: 0,
      frameCount: 19 * 24_000 + 481,
      tempo: 1,
      clicks: value.beatFrames.map((frame, index) =>
        index === 19 ? frame + 480 : frame,
      ),
      detector: clickDetector,
    };
    const result = analyzeTiming(value);
    expect(result.fresh?.p10).toBe(0);
    expect(result.fresh?.p90).toBe(0);
    expect(result.fresh?.max).toBe(10);
    const cells = formatTimingTable([result])
      .split('\n')[2]
      .split('|')
      .map((cell) => cell.trim());
    expect(cells[6]).toContain('0.0 ms (0.0…0.0)');
    expect(cells[6]).toContain('20 matched (saved pre-clean)');
    expect(cells[6]).toContain('min…max 0.0…+10.0 ms');
  });

  it.each(['budget', 'ambiguous'] as const)(
    'keeps the visible diagnostic when fresh placement is unavailable: %s',
    (reason) => {
      const value = run();
      const encoded = Buffer.from(value.captured.samples.buffer).toString(
        'base64',
      );
      const parsed = timingRunSchema.parse({
        ...value,
        freshUnavailable: reason,
        captured: { ...value.captured, samples: encoded },
        take: { ...value.take, source: 'saved', samples: encoded },
      });
      const result = analyzeTiming(parsed);
      expect(result.take).toBeDefined();
      const cells = formatTimingTable([result])
        .split('\n')[2]
        .split('|')
        .map((cell) => cell.trim());
      expect(cells[5]).toContain('matched');
      expect(cells[6]).toContain('matched');
      expect(cells[6]).toContain('fresh snapshot not measured');
      if (!parsed.take) throw new Error('The test needs a take');
      const unknown = analyzeTiming({
        ...parsed,
        take: { ...parsed.take, source: 'unknown' },
      });
      const unknownReport = formatTimingTable([unknown]);
      expect(unknownReport).toContain(
        'not measured: the take source is unknown',
      );
      expect(unknownReport).toContain('fresh snapshot not measured');
    },
  );
});
