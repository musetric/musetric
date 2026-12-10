import { z } from 'zod';
import { getMedian, getPercentile } from '../dsp/stats.js';
import { formatProtocol } from '../report.js';
import { type PlaysRun, playsRunSchema } from '../runs.js';
import { openMeasurePage } from './page.js';
import {
  createOutput,
  type MeasureOutput,
  type MeasureRequest,
} from './session.js';

const runName = 'plays.json';
const playSeconds = 2;
// Other native outputs rest this long after the last sound before they close (#1644).
const restSeconds = 30;

const rotate = (gaps: readonly number[], by: number) =>
  gaps.map((_, index) => gaps[(index + by) % gaps.length]);

const recordRuns = async (request: MeasureRequest, output: MeasureOutput) => {
  console.log(
    `Tapping Play ${request.cycles} times at each gap of ${request.gaps.join(', ')} s after the last Stop, silent, from ${request.startSeconds} s of the song`,
  );
  const page = await openMeasurePage(request.device);
  const runs: unknown[] = [];
  try {
    for (let cycle = 0; cycle < request.cycles; cycle += 1) {
      runs.push(
        JSON.parse(
          await page.callText({
            name: 'plays',
            startSeconds: request.startSeconds,
            gapsSeconds: rotate(request.gaps, cycle),
            playSeconds,
          }),
        ),
      );
      output.write(runName, JSON.stringify(runs));
      console.log(`Cycle ${cycle + 1} of ${request.cycles} done`);
    }
  } finally {
    page.close();
  }
};

const formatAmounts = (values: readonly number[]) =>
  values.length === 0
    ? 'none'
    : `${Math.round(getMedian(values))} ms, p90 ${Math.round(getPercentile(values, 90))} ms, min ${Math.round(Math.min(...values))} ms, max ${Math.round(Math.max(...values))} ms`;

type Play = PlaysRun['plays'][number];

const formatPlays = (label: string, plays: readonly Play[]) => {
  const moved = plays.flatMap((play) =>
    play.clickedAt !== undefined && play.movedAt !== undefined
      ? [play.movedAt - play.clickedAt]
      : [],
  );
  const playing = plays.flatMap((play) =>
    play.clickedAt !== undefined && play.playingAt !== undefined
      ? [play.playingAt - play.clickedAt]
      : [],
  );
  const missed = plays.filter((play) => play.clickedAt === undefined).length;
  const still = plays.length - missed - moved.length;
  return `| ${label} | ${plays.length} | ${formatAmounts(moved)} | ${formatAmounts(playing)} | ${missed}, ${still} |`;
};

const formatReport = (runs: readonly PlaysRun[]) => {
  const plays = runs.flatMap((run) => run.plays);
  const gaps = [
    ...new Set(plays.map((play) => Math.round(play.gapMs / 1000))),
  ].toSorted((first, second) => first - second);
  const byGap = gaps.map((gap) =>
    formatPlays(
      `${gap} s`,
      plays.filter((play) => Math.round(play.gapMs / 1000) === gap),
    ),
  );
  return [
    "| Gap after the last Stop | Plays | From the tap to the cursor's first move | From the tap to the state playing | Taps missed, cursor still after 5 s |",
    '| --- | --- | --- | --- | --- |',
    ...byGap,
    formatPlays(
      `under ${restSeconds} s`,
      plays.filter((play) => play.gapMs < restSeconds * 1000),
    ),
    formatPlays(
      `${restSeconds} s or more`,
      plays.filter((play) => play.gapMs >= restSeconds * 1000),
    ),
    formatPlays('all', plays),
    '',
    formatProtocol(runs.map((run) => run.protocol)),
  ].join('\n');
};

export const runPlays = async (request: MeasureRequest) => {
  if (
    !(request.cycles >= 1 && request.gaps.every((gap) => gap >= 0)) ||
    request.gaps.length === 0
  ) {
    throw new Error(
      '--cycles takes 1 or more, --gaps one gap or more, none negative',
    );
  }
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRuns(request, output);
  }
  const report = formatReport(
    z.array(playsRunSchema).parse(JSON.parse(output.read(runName))),
  );
  output.write('report.md', `${report}\n`);
  console.log(report);
};
