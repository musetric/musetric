import { beforeEach, expect, it, vi } from 'vitest';
import { measureRequest } from './measureRequest.fixture.js';
import { openCalibratedPage } from './session.js';

const { callText, close } = vi.hoisted(() => ({
  callText: vi.fn(),
  close: vi.fn(),
}));

vi.mock('./page.js', () => ({
  openMeasurePage: vi.fn().mockResolvedValue({ projectId: 1, callText, close }),
}));

const marker = 'PRIVATE-DEVICE-MARKER';
const latency = {
  engine: 'native',
  calibrates: true,
  sampleRate: 48000,
  latencySource: marker,
  reportedOutputFrameCount: 960,
  outputFrameCount: 960,
  recordingFrameCount: 960,
  inputLabel: marker,
  outputLabel: marker,
  outputKind: 'speaker',
};

const request = measureRequest();

beforeEach(() => {
  vi.restoreAllMocks();
  callText.mockReset();
  close.mockReset();
});

it('omits device labels and untrusted latency text from summary output', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  callText.mockResolvedValue(JSON.stringify(latency));
  await openCalibratedPage(request);
  expect(log).not.toHaveBeenCalled();
});

it('retains the normal command output', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  callText.mockResolvedValue(JSON.stringify(latency));
  await openCalibratedPage({ ...request, summaryOnly: false });
  expect(log.mock.calls.flat().join(' ')).toContain(marker);
});

it('does not print labels when calibration is requested', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  callText.mockResolvedValue(JSON.stringify({ calibrated: true, latency }));
  await openCalibratedPage({ ...request, calibrate: true });
  expect(log.mock.calls.flat().join(' ')).not.toContain(marker);
});
