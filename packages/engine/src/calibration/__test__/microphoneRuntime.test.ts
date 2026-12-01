import { describe, expect, it } from 'vitest';
import { loadTestCapture } from '../../audioSession/__test__/captureModule.js';
import { recordingLatencyCalibrationClickCount } from '../limits.js';
import { createMicrophoneCalibrationRuntime } from '../microphoneRuntime.worklet.js';
import {
  microphoneCalibrationChannel,
  type RecordingLatencyCalibrationDone,
} from '../protocol.cross.js';

const rate = 48000;
const blockSize = 128;
const levelPeriodFrameCount = 0.01 * rate;
const loopbackGain = 0.5;

const settle = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

const measure = async (latencyFrameCount: number) => {
  const channel = new MessageChannel();
  const result: { done?: RecordingLatencyCalibrationDone } = {};
  let levelCount = 0;
  const closed: number[] = [];
  const heardFrames: number[] = [];
  microphoneCalibrationChannel.outbound(channel.port2).bindHandlers({
    level: () => {
      levelCount += 1;
    },
    heard: (message) => {
      expect(closed).not.toContain(message.clickIndex);
      heardFrames[message.clickIndex] = levelCount * levelPeriodFrameCount;
    },
    closed: (message) => {
      closed.push(message.clickIndex);
    },
    done: (message) => {
      result.done = message;
    },
  });
  const runtime = createMicrophoneCalibrationRuntime({
    port: microphoneCalibrationChannel.inbound(channel.port1),
    capture: loadTestCapture(),
    sampleRate: rate,
  });
  runtime.handleStart({ searchOffsetFrameCount: 0 }, 0);
  const frameCount = 6 * rate;
  const played = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += blockSize) {
    const input = Float32Array.from(
      { length: blockSize },
      (_, index) =>
        loopbackGain * (played[frame + index - latencyFrameCount] ?? 0),
    );
    const output = new Float32Array(blockSize);
    runtime.process([[input]], [[output]], frame);
    played.set(output, frame);
  }
  await settle();
  channel.port1.close();
  channel.port2.close();
  return { done: result.done, closed, heardFrames, played };
};

describe('microphone calibration runtime', () => {
  it('plays each click at its frame', async () => {
    const { done, played } = await measure(Math.round(0.3 * rate));
    const clickFrames = done?.peaks.map((peak) => peak.clickFrame) ?? [];
    expect(clickFrames).toHaveLength(recordingLatencyCalibrationClickCount);
    for (const clickFrame of clickFrames) {
      expect(played[clickFrame - 1]).toBe(0);
      expect(Math.abs(played[clickFrame + 6])).toBeGreaterThan(0.1);
    }
  });

  it('times each click within a millisecond of its start', async () => {
    const latencyFrameCount = Math.round(0.3 * rate);
    const { done } = await measure(latencyFrameCount);
    expect(done?.peaks).toHaveLength(recordingLatencyCalibrationClickCount);
    for (const peak of done?.peaks ?? []) {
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
    const { closed } = await measure(Math.round(0.3 * rate));
    expect(closed).toEqual([0, 1, 2, 3, 4]);
  });

  it('hears each click within 150 ms of its arrival', async () => {
    const latencyFrameCount = Math.round(0.3 * rate);
    const { done, heardFrames } = await measure(latencyFrameCount);
    const clickFrames = done?.peaks.map((peak) => peak.clickFrame) ?? [];
    expect(heardFrames).toHaveLength(clickFrames.length);
    clickFrames.forEach((clickFrame, index) => {
      const delay = heardFrames[index] - clickFrame - latencyFrameCount;
      expect(delay).toBeGreaterThan(0);
      expect(delay).toBeLessThan(0.15 * rate);
    });
  });
});
