import type * as Fs from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { measureRequest } from './measureRequest.fixture.js';
import { runTiming } from './measureTiming.js';
import type * as Session from './session.js';

const { callText, close, write, mkdir } = vi.hoisted(() => ({
  callText: vi.fn(),
  close: vi.fn(),
  write: vi.fn(),
  mkdir: vi.fn(),
}));

vi.mock('node:fs', async () => ({
  ...(await vi.importActual<typeof Fs>('node:fs')),
  mkdirSync: mkdir,
}));

vi.mock('./session.js', async () => ({
  ...(await vi.importActual<typeof Session>('./session.js')),
  openCalibratedPage: vi
    .fn()
    .mockResolvedValue({ projectId: 1, callText, close }),
  createOutput: () => ({ write }),
}));

const request = measureRequest();

const sampleMarker = 'QUJDREVGR0hJSktMTU5PUA==';
const privateMarker = 'PRIVATE-DEVICE-MARKER';

beforeEach(() => {
  vi.clearAllMocks();
});

it('writes only numeric summary fields from a timing response', async () => {
  callText.mockResolvedValue(
    JSON.stringify({
      sampleRate: 48000,
      tempo: 1,
      startFrame: 0,
      beatFrames: [],
      playhead: [],
      captured: { sampleRate: 48000, samples: sampleMarker, chunks: [] },
      unheard: privateMarker,
      latency: {
        engine: 'native',
        calibrates: true,
        sampleRate: 48000,
        latencySource: 'calibrated',
        reportedOutputFrameCount: 960,
        outputFrameCount: 960,
        recordingFrameCount: 960,
        inputLabel: privateMarker,
        outputLabel: privateMarker,
        outputKind: 'speaker',
      },
      protocol: {
        engine: 'native',
        commands: 0,
        events: 0,
        playheadLines: 0,
        underruns: 0,
      },
    }),
  );
  await runTiming(request);
  expect(write).toHaveBeenCalledOnce();
  const [[name, text]] = write.mock.calls;
  expect(name).toBe('summary-1.json');
  expect(text).not.toContain(sampleMarker);
  expect(text).not.toContain(privateMarker);
  expect(text).not.toContain('samples');
  expect(JSON.parse(text).engine).toBe('native');
  expect(close).toHaveBeenCalledOnce();
});

it('does not expose a malformed or rejected response', async () => {
  callText.mockResolvedValueOnce(`not JSON ${sampleMarker} ${privateMarker}`);
  await expect(runTiming(request)).rejects.toThrow(
    /^The timing summary did not complete$/,
  );
  callText.mockRejectedValueOnce(new Error(`${sampleMarker} ${privateMarker}`));
  await expect(runTiming(request)).rejects.toThrow(
    /^The timing summary did not complete$/,
  );
  expect(write).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(2);
});

it('does not start when the summary destination already exists', async () => {
  mkdir
    .mockImplementationOnce(() => undefined)
    .mockImplementationOnce(() => {
      throw new Error('directory exists');
    });
  await expect(runTiming(request)).rejects.toThrow(
    'The summary directory could not be created',
  );
  expect(callText).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});
