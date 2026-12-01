import { describe, expect, it } from 'vitest';
import { loadTestCapture } from '../../audioSession/__test__/captureModule.js';
import { createMicrophoneCalibrationRuntime } from '../microphoneRuntime.worklet.js';
import {
  microphoneCalibrationChannel,
  type RecordingLatencyCalibrationDone,
  type RecordingLatencyCalibrationPeak,
  type RecordingLatencyCalibrationReady,
} from '../protocol.cross.js';
import { recordingLatencyCalibrationClickCount } from '../schedule.js';

const blockSize = 128;
const loopbackGain = 0.5;

const settle = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

type Measured = {
  ready?: RecordingLatencyCalibrationReady;
  done?: RecordingLatencyCalibrationDone;
  failed?: string;
  peaks: RecordingLatencyCalibrationPeak[];
  closed: number[];
  heardFrames: number[];
  played: Float32Array;
};

const measure = async (
  rate: number,
  latencyFrameCount: number,
  spoil?: (frame: number) => boolean,
): Promise<Measured> => {
  const channel = new MessageChannel();
  const result: Measured = {
    peaks: [],
    closed: [],
    heardFrames: [],
    played: new Float32Array(6 * rate),
  };
  let levelCount = 0;
  microphoneCalibrationChannel.outbound(channel.port2).bindHandlers({
    ready: (message) => {
      result.ready = message;
    },
    level: () => {
      levelCount += 1;
    },
    heard: (message) => {
      expect(result.closed).not.toContain(message.clickIndex);
      result.heardFrames[message.clickIndex] =
        levelCount * Math.round(0.01 * rate);
    },
    closed: (message) => {
      result.closed.push(message.clickIndex);
      result.peaks[message.clickIndex] = message.peak;
    },
    done: (message) => {
      result.done = message;
    },
    failed: (message) => {
      result.failed = message.message;
    },
  });
  const runtime = createMicrophoneCalibrationRuntime({
    port: microphoneCalibrationChannel.inbound(channel.port1),
    capture: loadTestCapture(),
    sampleRate: rate,
  });
  runtime.handleStart({ searchOffsetFrameCount: 0 }, 0);
  const { played } = result;
  for (let frame = 0; frame < played.length; frame += blockSize) {
    const input = Float32Array.from({ length: blockSize }, (_, index) =>
      spoil?.(frame + index)
        ? Number.NaN
        : loopbackGain * (played[frame + index - latencyFrameCount] ?? 0),
    );
    const output = new Float32Array(blockSize);
    runtime.process([[input]], [[output]], frame);
    played.set(
      output.subarray(0, Math.min(blockSize, played.length - frame)),
      frame,
    );
  }
  await settle();
  runtime.release();
  channel.port1.close();
  channel.port2.close();
  return result;
};

describe.each([44100, 48000, 96000])(
  'microphone calibration runtime at %i Hz',
  (rate) => {
    const latencyFrameCount = Math.round(0.3 * rate);

    it('boots with the count of the clicks the page shows', async () => {
      const { ready } = await measure(rate, latencyFrameCount);
      expect(ready?.clickCount).toBe(recordingLatencyCalibrationClickCount);
      expect(ready?.seconds).toBeCloseTo(5.35, 9);
    });

    it('plays each click at its frame', async () => {
      const { peaks, played } = await measure(rate, latencyFrameCount);
      expect(peaks).toHaveLength(recordingLatencyCalibrationClickCount);
      for (const peak of peaks) {
        expect(played[peak.clickFrame - 1]).toBe(0);
        expect(Math.abs(played[peak.clickFrame + 6])).toBeGreaterThan(0.1);
      }
    });

    it('times each click within a millisecond of its start', async () => {
      const { peaks, done } = await measure(rate, latencyFrameCount);
      for (const peak of peaks) {
        const delay = peak.onsetFrame - peak.clickFrame - latencyFrameCount;
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThan(0.001 * rate);
      }
      expect(done?.verdicts).toEqual(
        Array.from(
          { length: recordingLatencyCalibrationClickCount },
          () => 'clear',
        ),
      );
      expect(done?.outcome.kind).toBe('measured');
    });

    it('closes each window once', async () => {
      const { closed } = await measure(rate, latencyFrameCount);
      expect(closed).toEqual([0, 1, 2, 3, 4]);
    });

    it('hears each click within 150 ms of its arrival', async () => {
      const { peaks, heardFrames } = await measure(rate, latencyFrameCount);
      expect(heardFrames).toHaveLength(peaks.length);
      peaks.forEach((peak, index) => {
        const delay = heardFrames[index] - peak.clickFrame - latencyFrameCount;
        expect(delay).toBeGreaterThan(0);
        expect(delay).toBeLessThan(0.15 * rate);
      });
    });

    it('fails aloud on an input that is not finite', async () => {
      const { done, failed } = await measure(
        rate,
        latencyFrameCount,
        (frame) => frame === 2 * rate,
      );
      expect(done).toBeUndefined();
      expect(failed).toBe('The input of the calibration is not finite');
    });
  },
);
