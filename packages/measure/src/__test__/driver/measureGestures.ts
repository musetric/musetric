import {
  analyzeGesture,
  type GestureResult,
  readGlideReference,
} from '../analysis/gesture.js';
import { getFramesPerPixel, viewsFollow } from '../analysis/gestureChecks.js';
import { getMedian } from '../dsp/stats.js';
import { createGestureCases, type GestureDevice } from '../gestureCases.js';
import { type GestureCase } from '../gestureMoves.js';
import { gestureRunSchema } from '../gestureRun.js';
import { judgeCase, readCases, recordCases } from './cases.js';
import { type DeviceKind } from './device.js';
import { formatPageInput } from './input.js';
import {
  createOutput,
  type MeasureOutput,
  type MeasureRequest,
} from './session.js';

const gestureDevices: Record<DeviceKind, GestureDevice> = {
  android: { pointers: ['touch'], pinches: true },
  chrome: { pointers: ['mouse', 'touch'], pinches: true },
  desktop: { pointers: ['mouse', 'touch'], pinches: true },
  mac: { pointers: ['mouse'], pinches: false },
  iphone: { pointers: ['touch'], pinches: false },
};

const formatMedian = (values: readonly (number | undefined)[]) => {
  const found = values.filter((value) => value !== undefined);
  return found.length === 0 ? '' : `${Math.round(getMedian(found))} ms`;
};

const formatMoments = (results: readonly GestureResult[]) => [
  formatMedian(results.map((result) => result.firstHeldMs)),
  formatMedian(
    results.map(
      (result) => (result.movedFrames / result.run.sampleRate) * 1000,
    ),
  ),
  formatMedian(results.map((result) => result.letGoMs)),
];

const formatReport = (output: MeasureOutput, cases: readonly GestureCase[]) => {
  const played = readCases(output, gestureRunSchema).map((gesture) => ({
    ...gesture,
    runs: gesture.runs.map(analyzeGesture),
  }));
  const scales = played
    .filter((_, index) => cases[index].scales === true)
    .flatMap((gesture) => gesture.runs);
  const framesPerPixel = getMedian(scales.map(getFramesPerPixel));
  const reference = {
    framesPerPixel,
    glide: readGlideReference(
      played
        .filter((_, index) => cases[index].unpressedGlide === true)
        .flatMap((gesture) => gesture.runs.map((result) => result.glide)),
    ),
  };
  const shownSeconds = scales.map(
    (result) =>
      (result.run.pictureWidth * framesPerPixel) / result.run.sampleRate,
  );
  const rows = played.map((gesture, index) => {
    const { right, differed } = judgeCase(gesture, (result) =>
      [...cases[index].checks, viewsFollow].map((check) =>
        check(result, reference),
      ),
    );
    return [gesture.name, right, ...formatMoments(gesture.runs), differed];
  });
  return [
    '| Gesture | As the rule says | From the press to the hold | The song moved under it | From the release to play | What differed |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((cells) => `| ${cells.join(' | ')} |`),
    '',
    `By the drag of the cursor line the spectrogram shows ${getMedian(shownSeconds).toFixed(2)} s.`,
  ].join('\n');
};

export const runGestures = async (request: MeasureRequest) => {
  if (request.cycles < 1) {
    throw new Error('--cycles takes 1 or more');
  }
  const { startSeconds, device, cycles } = request;
  const cases = createGestureCases(gestureDevices[device.kind]);
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    console.log(
      `Playing ${cases.length} gestures ${cycles} times each, silent, from ${startSeconds} s of the song`,
    );
    await recordCases(request, output, () =>
      cases.map((item) => ({
        name: item.name,
        call: { name: 'gesture', startSeconds, gesture: item.gesture },
      })),
    );
  }
  const report = [
    formatReport(output, cases),
    ...formatPageInput(device.kind),
  ].join('\n');
  output.write('report.md', `${report}\n`);
  console.log(report);
};
