import { analyzeDelay } from '../analysis/delay.js';
import { formatDelayTable } from '../report.js';
import { delayRunSchema } from '../runs.js';
import { createVowelTone } from '../signals.js';
import { playFile, writeWav } from './audioFiles.js';
import {
  createOutput,
  formatSetup,
  type MeasureOutput,
  type MeasureRequest,
  openCalibratedPage,
} from './session.js';

const views = ['notes', 'spectrum'] as const;
const signalSampleRate = 48000;

type DelayView = (typeof views)[number];

const getRunName = (view: DelayView) => `delay-${view}.json`;

const prepareSignal = (request: MeasureRequest, output: MeasureOutput) => {
  if (request.signal !== undefined) {
    return request.signal;
  }
  const path = output.path('vowel.wav');
  writeWav(path, createVowelTone(signalSampleRate), signalSampleRate, 'pcm16');
  return path;
};

const recordRuns = async (request: MeasureRequest, output: MeasureOutput) => {
  const page = await openCalibratedPage(request);
  const playback = request.noSignal
    ? undefined
    : playFile(prepareSignal(request, output), {
        loop: true,
        volumeDb: request.volumeDb,
      });
  try {
    for (const view of views) {
      console.log(`Recording a ${request.seconds} s take in the ${view} view`);
      output.write(
        getRunName(view),
        await page.callText({
          name: 'delay',
          projectId: page.projectId,
          seconds: request.seconds,
          startSeconds: request.startSeconds,
          view,
        }),
      );
    }
  } finally {
    playback?.stop();
    page.close();
  }
};

const readRun = (output: MeasureOutput, view: DelayView) =>
  delayRunSchema.parse(JSON.parse(output.read(getRunName(view))));

export const runDelay = async (request: MeasureRequest) => {
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRuns(request, output);
  }
  const notes = readRun(output, 'notes');
  const report = [
    formatDelayTable(analyzeDelay(notes, readRun(output, 'spectrum'))),
    '',
    formatSetup(notes.latencyDuring ?? notes.latency),
  ].join('\n');
  output.write('report.md', `${report}\n`);
  console.log(report);
};
