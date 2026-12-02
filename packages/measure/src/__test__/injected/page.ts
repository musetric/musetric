import { type Engine } from '@musetric/engine';
import { type CursorOptions, measureCursor } from './cursor.js';
import { type DelayOptions, measureDelayTake } from './delay.js';
import { dispatchInput } from './dispatch.js';
import {
  type FailureOptions,
  measureFailure,
  measureRecovery,
} from './failure.js';
import { createFrameRuns } from './frame.js';
import { createPageHooks, type PageHooks } from './hooks.js';
import { createInputBridge } from './input.js';
import { calibrate, readMeasureLatency } from './latency.js';
import { epochNow } from './samples.js';
import { measureSeek, type SeekOptions } from './seek.js';
import {
  type BrowserCaptureOptions,
  captureBrowserMicrophone,
  recordSoundTake,
  type SoundTakeOptions,
} from './sound.js';
import { measureTimingTake, type TimingOptions } from './timing.js';

declare const musetricEngine: Engine | undefined;

const installMeasure = (hooks: PageHooks) => {
  const { engine } = hooks;
  const input = createInputBridge();
  const frameRuns = createFrameRuns(hooks);
  let kept = '';
  // eslint-disable-next-line musetric/no-global-state -- the driver calls the injected procedures through one entry point
  Object.assign(globalThis, {
    musetricMeasure: {
      latency: () => readMeasureLatency(engine),
      calibrate: async () => calibrate(hooks),
      timing: async (options: TimingOptions) =>
        measureTimingTake(hooks, options),
      delay: async (options: DelayOptions) => measureDelayTake(hooks, options),
      cursor: async (options: CursorOptions) =>
        measureCursor(hooks, options, input.send),
      inputDone: input.finish,
      dispatch: dispatchInput,
      failure: async (options: FailureOptions) =>
        measureFailure(hooks, options),
      recovery: async () => measureRecovery(hooks),
      seek: async (options: SeekOptions) => measureSeek(hooks, options),
      frameStart: frameRuns.start,
      frameStop: frameRuns.stop,
      frameShow: frameRuns.show,
      now: () => epochNow(),
      browserCapture: async (options: BrowserCaptureOptions) =>
        captureBrowserMicrophone(engine, options),
      take: async (options: SoundTakeOptions) =>
        recordSoundTake(hooks, options),
      keep: async (value: Promise<unknown>) => {
        kept = JSON.stringify(await value);
        return kept.length;
      },
      read: (start: number, length: number) =>
        kept.slice(start, start + length),
    },
  });
};

if (typeof musetricEngine === 'undefined') {
  throw new Error('The page has no engine to measure');
}
installMeasure(createPageHooks(musetricEngine));
