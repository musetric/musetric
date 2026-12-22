import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { maxTempoRatio, minTempoRatio } from '@musetric/audio/es';
import { analyzeTiming } from '../analysis/timing.js';
import { formatProtocol, formatTimingTable } from '../report.js';
import { timingRunSchema } from '../runs.js';
import {
  createOutput,
  formatSetup,
  type MeasureOutput,
  type MeasureRequest,
  openCalibratedPage,
} from './session.js';
import { timingSummary } from './timingSummary.js';

const getRunName = (tempo: number) => `timing-${tempo}.json`;

const recordSummaries = async (
  request: MeasureRequest,
  output: MeasureOutput,
) => {
  try {
    const page = await openCalibratedPage(request);
    try {
      for (const tempo of request.tempos) {
        const run = timingRunSchema.parse(
          JSON.parse(
            await page.callText({
              name: 'timing',
              projectId: page.projectId,
              seconds: request.seconds,
              tempo,
              unheard: request.unheard,
              over: request.over,
            }),
          ),
        );
        output.write(
          `summary-${String(tempo)}.json`,
          JSON.stringify(timingSummary(run, analyzeTiming(run))),
        );
      }
    } finally {
      page.close();
    }
  } catch {
    throw new Error('The timing summary did not complete');
  }
};

const recordRuns = async (request: MeasureRequest, output: MeasureOutput) => {
  const page = await openCalibratedPage(request);
  try {
    for (const tempo of request.tempos) {
      const over = request.over ? ' over an earlier take' : '';
      console.log(
        `Recording a ${request.seconds} s take at tempo ${tempo}${over}`,
      );
      output.write(
        getRunName(tempo),
        await page.callText({
          name: 'timing',
          projectId: page.projectId,
          seconds: request.seconds,
          tempo,
          unheard: request.unheard,
          over: request.over,
        }),
      );
    }
  } finally {
    page.close();
  }
};

export const runTiming = async (request: MeasureRequest) => {
  const outside = request.tempos.find(
    (tempo) => !(tempo >= minTempoRatio && tempo <= maxTempoRatio),
  );
  if (outside !== undefined) {
    throw new Error(
      `--tempos takes tempos from ${minTempoRatio} to ${maxTempoRatio}, as the player does, not ${outside}`,
    );
  }
  if (request.summaryOnly) {
    if (request.reanalyze) throw new Error('A summary cannot be reanalyzed');
    try {
      mkdirSync(dirname(request.outDir), { recursive: true });
      mkdirSync(request.outDir);
    } catch {
      throw new Error('The summary directory could not be created');
    }
    const output = createOutput(request.outDir);
    await recordSummaries(request, output);
    return;
  }
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRuns(request, output);
  }
  const runs = request.tempos.map((tempo) =>
    timingRunSchema.parse(JSON.parse(output.read(getRunName(tempo)))),
  );
  const report = [
    formatTimingTable(runs.map(analyzeTiming)),
    '',
    formatSetup(runs[0].latencyDuring ?? runs[0].latency),
    formatProtocol(runs.map((run) => run.protocol)),
  ].join('\n');
  output.write('report.md', `${report}\n`);
  console.log(report);
};
