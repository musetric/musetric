import {
  type CleaningReading,
  type CleaningRun,
  cleaningRunSchema,
  type CleaningWindow,
} from '../cleaningRun.js';
import { formatProtocol } from '../report.js';
import { countSince, readPercentile, toMs } from './callbackTimes.js';
import { openMeasurePage } from './page.js';
import {
  createOutput,
  type MeasureOutput,
  type MeasureRequest,
} from './session.js';

const runName = 'cleaning.json';
const quantumFrames = 128;

const recordRun = async (request: MeasureRequest, output: MeasureOutput) => {
  console.log(
    `Tapping a take of ${request.seconds} s on the speaker with the song at -120 dB, a second while the host cleans the first, then Play until every cleaning ends`,
  );
  const page = await openMeasurePage(request.device);
  try {
    output.write(
      runName,
      await page.callText({
        name: 'cleaning',
        projectId: page.projectId,
        seconds: request.seconds,
      }),
    );
  } finally {
    page.close();
  }
};

const kinds: Record<CleaningWindow['kind'], string> = {
  take: 'A take, nothing to clean',
  takeWhileCleaning: 'A take while the host cleans the first',
  playWhileCleaning: 'Play while the host cleans the takes',
};

const endings: Record<CleaningWindow['endedBy'], string> = {
  stop: 'Stop',
  cleaned: 'the last cleaning',
  songEnd: 'the song end',
  timeout: 'the time limit',
};

const cleaningIn = (before: CleaningReading, after: CleaningReading) =>
  before.cleaningsStarted > before.cleaningsDone ||
  after.cleaningsStarted > before.cleaningsStarted;

const sumOver = (
  readings: readonly CleaningReading[],
  count: (before: CleaningReading, after: CleaningReading) => number,
) =>
  readings
    .slice(1)
    .reduce((sum, after, index) => sum + count(readings[index], after), 0);

const formatWindow = (window: CleaningWindow) => {
  const { readings } = window;
  const [first] = readings;
  const last = readings.at(-1);
  if (last === undefined) {
    return `| ${kinds[window.kind]} | no readings | | | | | | |`;
  }
  const seconds = (last.ms - first.ms) / 1000;
  const cleaningSeconds =
    sumOver(readings, (before, after) =>
      cleaningIn(before, after) ? after.ms - before.ms : 0,
    ) / 1000;
  const lostFrames = last.inputLostFrames - first.inputLostFrames;
  const longest = Math.max(
    ...readings.slice(1).map((reading) => reading.longestCallbackMicros),
  );
  const steps = countSince(window.callbackTimesFirst, window.callbackTimesLast);
  return [
    kinds[window.kind],
    endings[window.endedBy],
    seconds.toFixed(1),
    cleaningSeconds.toFixed(1),
    String(last.underruns - first.underruns),
    `${lostFrames} (${(lostFrames / quantumFrames).toFixed(1)})`,
    String(last.inputOverruns - first.inputOverruns),
    toMs(longest),
    `${toMs(readPercentile(steps, 99))} / ${toMs(readPercentile(steps, 99.9))}`,
  ].join(' | ');
};

type StepTotals = { ms: number; underruns: number; lostFrames: number };

const describeTotals = (totals: StepTotals) =>
  `${(totals.ms / 1000).toFixed(1)} s, ${totals.underruns} underruns, ${totals.lostFrames} input frames lost`;

const formatSplit = (windows: readonly CleaningWindow[]) => {
  const withCleaning: StepTotals = { ms: 0, underruns: 0, lostFrames: 0 };
  const without: StepTotals = { ms: 0, underruns: 0, lostFrames: 0 };
  for (const window of windows) {
    const { readings } = window;
    readings.slice(1).forEach((after, index) => {
      const before = readings[index];
      const totals = cleaningIn(before, after) ? withCleaning : without;
      totals.ms += after.ms - before.ms;
      totals.underruns += after.underruns - before.underruns;
      totals.lostFrames += after.inputLostFrames - before.inputLostFrames;
    });
  }
  return `Read in half-second steps: with a cleaning on the host ${describeTotals(withCleaning)}; without one ${describeTotals(without)}.`;
};

const formatReport = (run: CleaningRun) =>
  [
    `Takes of ${run.seconds} s on the speaker with the song at -120 dB${run.calibrationSkipped ? ', the calibration skipped as its Skip does' : ''}.`,
    '',
    '| Window | Ended by | Seconds | Seconds with a cleaning | Output underruns | Input frames lost (quanta) | Input overruns | Longest callback, ms | 99th / 99.9th percentile, ms |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...run.windows.map((window) => `| ${formatWindow(window)} |`),
    '',
    formatSplit(run.windows),
    ...(run.failed === undefined ? [] : ['', `A step failed: ${run.failed}`]),
    '',
    formatProtocol([run.protocol]),
  ].join('\n');

export const runCleaning = async (request: MeasureRequest) => {
  if (Number.isNaN(request.seconds) || request.seconds <= 0) {
    throw new Error('--seconds takes a positive length of a take');
  }
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRun(request, output);
  }
  const report = formatReport(
    cleaningRunSchema.parse(JSON.parse(output.read(runName))),
  );
  output.write('report.md', `${report}\n`);
  console.log(report);
};
