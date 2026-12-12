import { getPercentile, getSpread, type Spread } from '../dsp/stats.js';
import { type DelayRun } from '../runs.js';

const settleMs = 2000;
const tailMs = 500;

const getSteadyEdges = (run: DelayRun) =>
  run.edges.filter(
    (edge) =>
      edge.startedAt > run.startedAt + settleMs &&
      edge.startedAt < run.stoppedAt - tailMs,
  );

type EdgeLog = DelayRun['edges'][number];

const getBehindMs = (
  edges: readonly EdgeLog[],
  sampleRate: number,
  readEdge: (edge: EdgeLog) => number,
) =>
  edges.flatMap((edge) => {
    const frame = readEdge(edge);
    return frame < 0
      ? []
      : [((edge.playheadFrame - frame) / sampleRate) * 1000];
  });

export type ArrivalSpread = {
  count: number;
  p50: number;
  p99: number;
  max: number;
};

const getArrivals = (run: DelayRun): ArrivalSpread => {
  const delays = run.arrivals
    .filter(
      (arrival) =>
        arrival[0] > run.startedAt + settleMs && arrival[0] < run.stoppedAt,
    )
    .map((arrival) => {
      const [captureMs, arrivalMs, frameCount, sampleRate] = arrival;
      return arrivalMs - (captureMs + (frameCount / sampleRate) * 1000);
    });
  return {
    count: delays.length,
    p50: getPercentile(delays, 50),
    p99: getPercentile(delays, 99),
    max: getPercentile(delays, 100),
  };
};

export type NewestAudio = {
  audio: Spread;
  arrivals: ArrivalSpread;
};

export const analyzeNewestAudio = (run: DelayRun): NewestAudio => ({
  audio: getSpread(
    getBehindMs(getSteadyEdges(run), run.sampleRate, (edge) => edge.writtenEnd),
  ),
  arrivals: getArrivals(run),
});

const toMs = (frameCount: number, sampleRate: number) =>
  (frameCount / sampleRate) * 1000;

export type DelayResult = NewestAudio & {
  renderCount: number;
  line: Spread;
  spectrum: Spread;
  renderMs: Spread;
  roundTripMs?: number;
  reportedOutputMs: number;
  outputMs: number;
  latencySource: string;
};

export const analyzeDelay = (
  notes: DelayRun,
  spectrum: DelayRun,
): DelayResult => {
  const { sampleRate, latency } = notes;
  const noteEdges = getSteadyEdges(notes);
  const spectrumEdges = getSteadyEdges(spectrum);
  const roundTrip = notes.latencyDuring?.timedRoundTripFrameCount;
  return {
    ...analyzeNewestAudio(notes),
    renderCount: noteEdges.length,
    line: getSpread(
      getBehindMs(noteEdges, sampleRate, (edge) => edge.pitchEdge),
    ),
    spectrum: getSpread(
      getBehindMs(spectrumEdges, sampleRate, (edge) => edge.energyEdge),
    ),
    renderMs: getSpread(
      noteEdges.map((edge) => edge.renderedAt - edge.startedAt),
    ),
    roundTripMs:
      roundTrip === undefined ? undefined : toMs(roundTrip, sampleRate),
    reportedOutputMs: toMs(latency.reportedOutputFrameCount, sampleRate),
    outputMs: toMs(latency.outputFrameCount, sampleRate),
    latencySource: latency.latencySource,
  };
};
