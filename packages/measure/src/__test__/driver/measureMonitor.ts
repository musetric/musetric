import { analyzeNewestAudio } from '../analysis/delay.js';
import {
  type MonitoringStatus,
  type MonitorRun,
  monitorRunSchema,
} from '../monitorRun.js';
import { formatNewestAudioTable } from '../report.js';
import { openMeasurePage } from './page.js';
import { createOutput, type MeasureRequest } from './session.js';

const runName = 'monitor.json';
const silentDb = 120;
const stallFrames = (request: MeasureRequest) =>
  Math.round((request.stallMs / 1000) * 48_000);

const describeStatus = (status: MonitoringStatus) => {
  if (status.delayMs !== undefined) {
    return `${status.status}, ${status.delayMs.toFixed(1)} ms`;
  }
  const { refusal } = status;
  if (!refusal) {
    return status.status;
  }
  const details = [
    refusal.output,
    refusal.reason,
    refusal.delayMs === undefined
      ? undefined
      : `${refusal.delayMs.toFixed(1)} ms`,
    refusal.couplingDb === undefined
      ? undefined
      : `${refusal.couplingDb.toFixed(1)} dB`,
    refusal.mostLevel === undefined
      ? undefined
      : `at most ${refusal.mostLevel.toFixed(2)}`,
  ].filter((detail) => detail !== undefined);
  const told = details.length === 0 ? '' : ` (${details.join(', ')})`;
  return `${status.status}: ${refusal.kind}${told}`;
};

type Level = MonitorRun['windows'][number]['input'];

const joinLevels = (levels: Level[]) => {
  const frames = levels.reduce((sum, level) => sum + level.frames, 0);
  const squares = levels.reduce(
    (sum, level) => sum + level.rms * level.rms * level.frames,
    0,
  );
  return frames === 0 ? 0 : Math.sqrt(squares / frames);
};

const toDb = (value: number, shift = 0) =>
  value > 0 ? `${(20 * Math.log10(value) + shift).toFixed(1)} dBFS` : 'none';

const countKeys = [
  'gaps',
  'drops',
  'droppedFrames',
  'brokenFrames',
  'longCalls',
] as const;

type CountKey = (typeof countKeys)[number];

const sumCounts = (run: MonitorRun) => {
  const total: Record<CountKey, number> = {
    gaps: 0,
    drops: 0,
    droppedFrames: 0,
    brokenFrames: 0,
    longCalls: 0,
  };
  let last: MonitorRun['windows'][number] | undefined = undefined;
  for (const window of run.windows) {
    if (last && window.playedFrames < last.playedFrames) {
      for (const key of countKeys) {
        total[key] += last[key];
      }
    }
    last = window;
  }
  if (last) {
    for (const key of countKeys) {
      total[key] += last[key];
    }
  }
  return total;
};

const formatRun = (run: MonitorRun) => {
  const last = run.windows.at(-1);
  const counts = sumCounts(run);
  const droppedMs = (counts.droppedFrames / run.sampleRate) * 1000;
  return [
    '| Route | Level | Opened | Opening | Ended | Reopenings | Silences | Longest silence | Gaps | Drops | Dropped | Broken frames | Long calls | Underruns of the output | Voice heard, RMS | Voice added before the -120 dB of the page, RMS |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    `| ${run.route ?? "the phone's own"} | ${run.level} | ${describeStatus(run.opened)} | ${Math.round(run.openMs)} ms | ${describeStatus(run.ended)} | ${last?.reopenings ?? 0} | ${last?.silences ?? 0} | ${Math.round(last?.longestSilenceMs ?? 0)} ms | ${counts.gaps} | ${counts.drops} | ${Math.round(droppedMs)} ms | ${counts.brokenFrames} | ${counts.longCalls} | ${run.underruns} | ${toDb(joinLevels(run.windows.map((window) => window.input)))} | ${toDb(joinLevels(run.windows.map((window) => window.mixed)), silentDb)} |`,
  ].join('\n');
};

const formatTake = (run: MonitorRun) =>
  run.take
    ? [
        '',
        '',
        'The take in progress, recorded with the voice on:',
        '',
        formatNewestAudioTable(analyzeNewestAudio(run.take)),
      ].join('\n')
    : '';

const formatStall = (run: MonitorRun) => {
  const { stalledAtMs } = run;
  if (stalledAtMs === undefined) {
    return '';
  }
  const near = run.windows.filter(
    (window) =>
      window.atMs >= stalledAtMs - 1000 && window.atMs <= stalledAtMs + 3000,
  );
  return [
    '',
    `The voice's input was made to read late ${Math.round(stalledAtMs)} ms after the voice opened.`,
    '',
    '| At | Delay | Muted | Reopenings | Silences | Longest silence | Played frames |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...near.map(
      (window) =>
        `| ${Math.round(window.atMs)} ms | ${window.delayMs?.toFixed(1) ?? 'none'} | ${window.muted?.kind ?? 'no'} | ${window.reopenings} | ${window.silences} | ${Math.round(window.longestSilenceMs)} ms | ${window.playedFrames} |`,
    ),
  ].join('\n');
};

export const runMonitor = async (request: MeasureRequest) => {
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    const song = request.record ? 'Recording a take over' : 'Playing';
    const limit =
      request.mostDelayMs === undefined
        ? ''
        : `, up to ${request.mostDelayMs} ms late`;
    console.log(
      `${song} the song from ${request.startSeconds} s at -120 dB and hearing the voice for ${request.seconds} s at the level ${request.level}${limit}`,
    );
    const page = await openMeasurePage(request.device);
    try {
      output.write(
        runName,
        await page.callText({
          name: 'monitor',
          projectId: page.projectId,
          record: request.record,
          seconds: request.seconds,
          startSeconds: request.startSeconds,
          level: request.level,
          route: request.route,
          mostDelayMs: request.mostDelayMs,
          stallSeconds: request.stallSeconds,
          stallFrames: stallFrames(request),
        }),
      );
    } finally {
      page.close();
    }
  }
  const run = monitorRunSchema.parse(JSON.parse(output.read(runName)));
  const report = `${formatRun(run)}${formatTake(run)}${formatStall(run)}`;
  output.write('report.md', `${report}\n`);
  console.log(report);
};
