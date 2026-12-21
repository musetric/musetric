import { describe, expect, it } from 'vitest';
import { readFreshTake } from '../freshTake.js';
import { formatTimingTable } from '../report.js';
import { type TimingRun } from '../runs.js';
import { analyzeTiming } from './timing.js';

const rate = 8_000;
const snapshot = (tempo: number) => {
  const samples = new Int16Array(rate);
  for (const start of [1_000, 5_000]) {
    for (let index = 0; index < 400; index += 1) {
      samples[start + index] = Math.round(
        20_000 *
          Math.sin((2 * Math.PI * 880 * index) / rate) *
          Math.exp(-index / (rate * 0.015)),
      );
    }
  }
  const spans = [
    [0, 1_101],
    [1_101, 1_500],
    [1_900, rate],
  ] as const;
  const pieces = spans.map((span) => {
    const [from, to] = span;
    return {
      firstFrame: Math.round(2_000 + from * tempo),
      frameCount: to - from,
      tempo,
    };
  });
  const header = new TextEncoder().encode(
    JSON.stringify({ sampleRate: rate, pieces }),
  );
  const count = spans.reduce((sum, span) => sum + span[1] - span[0], 0);
  const buffer = new ArrayBuffer(4 + header.length + count * 2);
  const view = new DataView(buffer);
  view.setUint32(0, header.length, true);
  new Uint8Array(buffer, 4, header.length).set(header);
  let position = 4 + header.length;
  for (const [from, to] of spans) {
    for (let index = from; index < to; index += 1) {
      view.setInt16(position, samples[index], true);
      position += 2;
    }
  }
  return buffer;
};

const run = (tempo: number): TimingRun => ({
  sampleRate: rate,
  tempo,
  startFrame: 2_000,
  beatFrames: [1_000, 5_000].map((frame) => 2_000 + frame * tempo),
  playhead: [],
  captured: {
    sampleRate: rate,
    samples: new Float32Array(rate),
    chunks: [[0, 0]],
  },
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

describe('fresh snapshot through the timing report', () => {
  it.each([1, 0.75])(
    'maps split and gapped PCM at tempo %s to placement errors',
    (tempo) => {
      const fresh = readFreshTake(snapshot(tempo), rate, tempo);
      expect(fresh).toBeDefined();
      expect(fresh?.clicks).toEqual([1_001, 5_001]);
      const result = analyzeTiming({ ...run(tempo), fresh });
      expect(result.fresh?.errors).toEqual([0.125, 0.125]);
      expect(formatTimingTable([result])).toContain(
        '2 matched (saved pre-clean)',
      );
      expect(
        Object.keys(fresh ?? {}).sort((a, b) => a.localeCompare(b)),
      ).toEqual([
        'clicks',
        'detector',
        'firstFrame',
        'frameCount',
        'sampleRate',
        'tempo',
      ]);
      const overlapping = analyzeTiming({
        ...run(tempo),
        fresh,
        over: true,
        take: { firstFrame: 2_000, samples: new Float32Array(rate) },
      });
      expect(overlapping.take?.count).toBe(0);
      expect(formatTimingTable([overlapping])).toContain(
        'not measured: overlaps an earlier take',
      );
    },
  );
});

describe('fresh window memory boundary', () => {
  it('accepts exactly the configured sample limit without returning PCM', () => {
    const count = 1_048_576;
    const sampleRate = 48_000;
    const header = new TextEncoder().encode(
      JSON.stringify({
        sampleRate,
        pieces: [{ firstFrame: 0, frameCount: count, tempo: 1 }],
      }),
    );
    const buffer = new ArrayBuffer(4 + header.length + count * 2);
    new DataView(buffer).setUint32(0, header.length, true);
    new Uint8Array(buffer, 4, header.length).set(header);
    const result = readFreshTake(buffer, sampleRate, 1);
    expect(result?.frameCount).toBe(count);
    expect(result?.clicks).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('samples');
  });
});
