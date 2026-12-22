import { type ClickErrors, type TimingResult } from '../analysis/timing.js';
import { type TimingRun } from '../runs.js';

const finite = (value: number) => (Number.isFinite(value) ? value : undefined);

const spread = (value: ClickErrors | undefined) =>
  value && {
    count: value.count,
    median: finite(value.median),
    p10: finite(value.p10),
    p90: finite(value.p90),
    min: finite(value.min),
    max: finite(value.max),
  };

const stopStatus = (value: TimingResult['stopToSilence']) => {
  if (!value) return 'capture-unavailable';
  if ('reason' in value) return value.reason;
  return 'measured';
};

export const timingSummary = (run: TimingRun, result: TimingResult) => {
  const latency = run.latencyDuring ?? run.latency;
  return {
    engine: latency.engine,
    sampleRate: run.sampleRate,
    tempo: run.tempo,
    calibrated: latency.latencySource === 'calibrated',
    reportedOutputFrames: latency.reportedOutputFrameCount,
    outputFrames: latency.outputFrameCount,
    recordingFrames: latency.recordingFrameCount,
    capturedFrames: run.captured.samples.length,
    freshFrames: run.fresh?.frameCount,
    heardClicks: result.heardClickCount,
    playhead: spread(result.playhead),
    fresh: spread(result.fresh),
    visible: spread(result.take),
    visibleSource: result.takeSource,
    freshUnavailable: result.freshUnavailable,
    renderToSoundMs: finite(result.renderToSoundMs),
    takeEndMs:
      result.takeEnd && 'againstCursorMs' in result.takeEnd
        ? finite(result.takeEnd.againstCursorMs)
        : undefined,
    stopStatus: stopStatus(result.stopToSilence),
    stopToSilenceMs:
      result.stopToSilence && 'ms' in result.stopToSilence
        ? finite(result.stopToSilence.ms)
        : undefined,
    stopFloorBelowDb:
      result.stopToSilence && 'floorBelowDb' in result.stopToSilence
        ? finite(result.stopToSilence.floorBelowDb)
        : undefined,
    underruns: run.protocol.underruns,
    allocations: run.protocol.allocations,
  };
};
