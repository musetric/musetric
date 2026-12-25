import { warmUpOrt } from '../runtime/ortWarmup.js';
import { serveOrtWasmFromBundle } from '../runtime/ortWasm.js';
import { waitMusetricWebGpuDeviceLoss } from '../runtime/webgpuDevice.js';
import { analyzeChords } from './browserChords.js';
import { describeLogged, startJobExecutor } from './browserExecutor.js';
import { type BrowserJobApis } from './browserJob.js';
import { analyzeKey } from './browserKey.js';
import { analyzeLeadPitch } from './browserLeadPitch.js';
import { analyzeRhythm } from './browserRhythm.js';
import { separate } from './browserSeparation.js';
import { transcribeAudio } from './browserTranscribe.js';
import { analyzeChordsApiName } from './chordsApi.js';
import { jobSocketPath } from './jobProtocol.js';
import { analyzeKeyApiName } from './keyApi.js';
import { analyzeLeadPitchApiName } from './leadPitchApi.js';
import { analyzeRhythmApiName } from './rhythmApi.js';
import { separateApiName } from './separationApi.js';
import { transcribeAudioApiName } from './transcribeApi.js';

declare const window: { location: { reload: () => void } };

const ortWarmupParameter = 'ortWarmup';

const apis: BrowserJobApis = {
  [separateApiName]: separate,
  [transcribeAudioApiName]: transcribeAudio,
  [analyzeChordsApiName]: analyzeChords,
  [analyzeRhythmApiName]: analyzeRhythm,
  [analyzeKeyApiName]: analyzeKey,
  [analyzeLeadPitchApiName]: analyzeLeadPitch,
};

const readJobUrl = (): string => {
  const url = new URL(jobSocketPath, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
};

serveOrtWasmFromBundle();

const ortWarmupSeconds = Number(
  new URLSearchParams(location.search).get(ortWarmupParameter) ?? 0,
);
const ortReady =
  ortWarmupSeconds > 0
    ? warmUpOrt(ortWarmupSeconds * 1000).catch((error: unknown) => {
        console.warn('ONNX Runtime warm-up failed', error);
      })
    : undefined;

const executor = startJobExecutor({
  jobUrl: readJobUrl(),
  apis,
  deviceLost: waitMusetricWebGpuDeviceLoss(),
  reconnectDelayMs: 3000,
  restart: () => {
    window.location.reload();
  },
  ready: ortReady,
});

const forwardConsole = (level: 'error' | 'warn'): void => {
  const original = console[level];
  console[level] = (...values: unknown[]) => {
    original(...values);
    executor.log(level, values.map(describeLogged).join(' '));
  };
};

forwardConsole('error');
forwardConsole('warn');
addEventListener('error', (event) => {
  executor.log(
    'error',
    `${describeLogged(event.error ?? event.message)} at ${event.filename}:${event.lineno}`,
  );
});
addEventListener('unhandledrejection', (event) => {
  executor.log('error', `Unhandled rejection: ${describeLogged(event.reason)}`);
});
