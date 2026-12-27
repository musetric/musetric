import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterAll, expect, it, vi } from 'vitest';
import {
  microphoneCalibrationChannel,
  type RecordingLatencyCalibrationDone,
  type RecordingLatencyCalibrationReady,
} from '../protocol.cross.js';
import { recordingLatencyCalibrationClickCount } from '../schedule.js';

const rate = 48000;
const blockSize = 128;
const latencyFrameCount = Math.round(0.25 * rate);

const settle = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

afterAll(() => {
  vi.unstubAllGlobals();
});

type Processor = {
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
};

it('boots on the capture module, calibrates and releases', async () => {
  const channel = new MessageChannel();
  const registered: { found?: new () => Processor } = {};
  vi.stubGlobal(
    'AudioWorkletProcessor',
    // eslint-disable-next-line musetric/no-classes -- the processor extends AudioWorkletProcessor, so its stand-in is a class
    class {
      port = channel.port1;
    },
  );
  vi.stubGlobal(
    'registerProcessor',
    (_name: string, found: new () => Processor) => {
      registered.found = found;
    },
  );
  vi.stubGlobal('sampleRate', rate);
  vi.stubGlobal('currentTime', 0);
  vi.stubGlobal('currentFrame', 0);
  await import('../microphone.worklet.js');
  if (!registered.found) {
    throw new Error('The processor was not registered');
  }
  const processor = new registered.found();

  const page = microphoneCalibrationChannel.outbound(channel.port2);
  const heard: {
    ready?: RecordingLatencyCalibrationReady;
    done?: RecordingLatencyCalibrationDone;
    failed?: string;
  } = {};
  page.bindHandlers({
    ready: (message) => {
      heard.ready = message;
    },
    level: () => undefined,
    heard: () => undefined,
    closed: () => undefined,
    roundBegan: () => undefined,
    roundOver: () => undefined,
    done: (message) => {
      heard.done = message;
    },
    failed: (message) => {
      heard.failed = message.message;
    },
  });
  const captureModule = new WebAssembly.Module(
    readFileSync(
      createRequire(import.meta.url).resolve('@musetric/dsp/capture.wasm'),
    ),
  );
  page.methods.boot({ captureModule });
  await settle();
  expect(heard.failed).toBeUndefined();
  expect(heard.ready?.clickCount).toBe(recordingLatencyCalibrationClickCount);

  page.methods.start({ searchOffsetFrameCount: 0 });
  await settle();
  const played = new Float32Array(6 * rate);
  for (let frame = 0; frame < played.length; frame += blockSize) {
    vi.stubGlobal('currentFrame', frame);
    const input = Float32Array.from(
      { length: blockSize },
      (_, index) => 0.5 * (played[frame + index - latencyFrameCount] ?? 0),
    );
    const output = new Float32Array(blockSize);
    expect(processor.process([[input]], [[output]])).toBe(true);
    played.set(output, frame);
  }
  await settle();
  expect(heard.failed).toBeUndefined();
  expect(heard.done?.outcome.kind).toBe('measured');
  expect(heard.done?.verdicts).toEqual(
    Array.from(
      { length: recordingLatencyCalibrationClickCount },
      () => 'clear',
    ),
  );

  page.methods.release();
  await settle();
  expect(heard.failed).toBeUndefined();
  channel.port1.close();
  channel.port2.close();
});
