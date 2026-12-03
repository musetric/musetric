import { type SpectrogramViewMode } from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import { type PageHooks } from './hooks.js';
import { type MeasureLatency, readMeasureLatency } from './latency.js';
import { epochNow } from './samples.js';
import { recordTemporaryTake } from './temporaryTake.js';
import { type EdgeLog } from './workerChannel.js';

const latencyReadDelayMs = 2000;

export type DelayRun = {
  sampleRate: number;
  view: SpectrogramViewMode;
  startedAt: number;
  stoppedAt: number;
  arrivals: [
    captureEpochMs: number,
    arrivalEpochMs: number,
    frameCount: number,
    sampleRate: number,
  ][];
  edges: EdgeLog[];
  latency: MeasureLatency;
  latencyDuring?: MeasureLatency;
};

export const measureDelayTake = async (
  hooks: PageHooks,
  options: MeasureCalls['delay'],
): Promise<DelayRun> => {
  const { engine } = hooks;
  const { sampleRate } = engine.opened;
  const latency = readMeasureLatency(engine);
  const arrivals: DelayRun['arrivals'] = [];
  let startedAt = 0;
  let stoppedAt = 0;
  let latencyDuring: MeasureLatency | undefined = undefined;

  await hooks.workers.watchFrames();
  await recordTemporaryTake(
    hooks,
    {
      projectId: options.projectId,
      startFrame: Math.round(options.startSeconds * sampleRate),
      seconds: options.seconds,
      tempo: 1,
      songVolume: 0,
      metronome: false,
      output: 'aloud',
      view: options.view,
    },
    () => {
      startedAt = epochNow();
      const unsubscribe = hooks.listenCaptured((chunk) => {
        arrivals.push([
          performance.timeOrigin + chunk.startMs,
          epochNow(),
          chunk.samples.length,
          chunk.sampleRate,
        ]);
      });
      const latencyTimeout = setTimeout(() => {
        latencyDuring = readMeasureLatency(engine);
      }, latencyReadDelayMs);
      return () => {
        stoppedAt = epochNow();
        clearTimeout(latencyTimeout);
        unsubscribe();
      };
    },
  );

  const { edges } = await hooks.workers.takeFrames();

  return {
    sampleRate,
    view: options.view,
    startedAt,
    stoppedAt,
    arrivals,
    edges,
    latency,
    latencyDuring,
  };
};
