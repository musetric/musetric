import { getMedian } from '../dsp/stats.js';
import { formatProtocol } from '../report.js';
import { type LoadRun, loadRunSchema } from '../runs.js';
import { openMeasurePage } from './page.js';
import {
  createOutput,
  type MeasureOutput,
  type MeasureRequest,
} from './session.js';

const runName = 'load.json';
const stepMicros = 10;

const recordRun = async (
  request: MeasureRequest,
  tempo: number,
  output: MeasureOutput,
) => {
  console.log(
    `Looping ${request.loopSeconds} s from ${request.startSeconds} s for ${request.turns} turns, silent, at tempo ${tempo}, ${request.semitones} semitones, voice octave ${request.octave}`,
  );
  const page = await openMeasurePage(request.device);
  try {
    output.write(
      runName,
      await page.callText({
        name: 'loopLoad',
        startSeconds: request.startSeconds,
        loopSeconds: request.loopSeconds,
        turns: request.turns,
        tempo,
        semitones: request.semitones,
        voiceOctave: request.octave,
        takes: request.takes,
      }),
    );
  } finally {
    page.close();
  }
};

const toMs = (micros: number) => (micros / 1000).toFixed(2);

type Reading = LoadRun['readings'][number];

const formatReadings = (label: string, readings: readonly Reading[]) => {
  const longest = readings.map((reading) => reading.longestCallbackMicros);
  return longest.length === 0
    ? `| ${label} | 0 | – | – | – |`
    : `| ${label} | ${longest.length} | ${toMs(getMedian(longest))} | ${toMs(Math.min(...longest))} | ${toMs(Math.max(...longest))} |`;
};

type CallbackStep = {
  from: number;
  count: number;
};

const countSince = (run: LoadRun): CallbackStep[] => {
  const first = new Map(run.callbackTimesFirst);
  return run.callbackTimesLast
    .map((pair) => ({
      from: pair[0],
      count: pair[1] - (first.get(pair[0]) ?? 0),
    }))
    .filter((step) => step.count > 0);
};

const countAll = (steps: readonly CallbackStep[]) =>
  steps.reduce((sum, step) => sum + step.count, 0);

const readPercentile = (steps: readonly CallbackStep[], percentile: number) => {
  const total = countAll(steps);
  let passed = 0;
  for (const step of steps) {
    passed += step.count;
    if (passed >= (total * percentile) / 100) {
      return step.from + stepMicros;
    }
  }
  return Number.NaN;
};

const formatTimes = (run: LoadRun) => {
  const steps = countSince(run);
  const total = countAll(steps);
  return `Callbacks from the first reading to the last: ${total}; the median under ${toMs(readPercentile(steps, 50))} ms, the 99th percentile under ${toMs(readPercentile(steps, 99))} ms, the 99.9th under ${toMs(readPercentile(steps, 99.9))} ms.`;
};

const formatTakes = (run: LoadRun) => {
  const { sampleRate, seededFrames, takesInLoop } = run;
  const parts = [String(takesInLoop.length)];
  parts.push(
    ...takesInLoop.map(
      (take) =>
        `from ${(take.songStartFrame / sampleRate).toFixed(2)} s, ${take.frameCount} frames kept`,
    ),
  );
  if (seededFrames.length > 0) {
    parts.push(`seeded ${seededFrames.join(' and ')} frames`);
  }
  return parts.join('; ');
};

const formatReport = (run: LoadRun) => {
  const { readings, sampleRate } = run;
  const turns = readings.filter((reading) => reading.kind === 'turn');
  const firstTurn = readings.findIndex((reading) => reading.kind === 'turn');
  const middles = readings.filter((reading) => reading.kind === 'middle');
  const afterTurns = readings.filter(
    (reading, index) =>
      reading.kind === 'middle' && firstTurn >= 0 && index > firstTurn,
  );
  const underruns =
    (readings.at(-1)?.underruns ?? 0) - (readings[0]?.underruns ?? 0);
  return [
    `A loop of ${((run.toFrame - run.fromFrame) / sampleRate).toFixed(2)} s from ${(run.fromFrame / sampleRate).toFixed(2)} s, ${turns.length} turns, at tempo ${run.tempo}, ${run.semitones} semitones, voice octave ${run.voiceOctave}, silent at -120 dB; takes in the loop: ${formatTakes(run)}, at volume ${run.recordingVolume}.`,
    '',
    '| The longest callback since the reading before, ms | Readings | Median | Least | Most |',
    '| --- | --- | --- | --- | --- |',
    formatReadings(
      'read at a turn: the half of the pass before it, the turn included',
      turns,
    ),
    formatReadings(
      'read in the middle of a pass: the half after a turn',
      afterTurns,
    ),
    formatReadings(
      'read in the middle of the first pass: from Play, its start included',
      middles.filter((reading) => !afterTurns.includes(reading)),
    ),
    '',
    `Turns, in order, ms: ${turns.map((reading) => toMs(reading.longestCallbackMicros)).join(', ')}.`,
    formatTimes(run),
    `Underruns from the first reading to the last: ${underruns}.`,
    '',
    formatProtocol([run.protocol]),
  ].join('\n');
};

export const runLoad = async (request: MeasureRequest) => {
  const [tempo, ...more] = request.tempos;
  if (
    !(request.turns >= 1 && request.loopSeconds > 0 && tempo > 0) ||
    more.length > 0
  ) {
    throw new Error(
      '--turns takes 1 or more, --loop more than 0, --tempos one tempo above 0',
    );
  }
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRun(request, tempo, output);
  }
  const report = formatReport(
    loadRunSchema.parse(JSON.parse(output.read(runName))),
  );
  output.write('report.md', `${report}\n`);
  console.log(report);
};
