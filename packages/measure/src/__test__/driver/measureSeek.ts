import { analyzeSeek } from '../analysis/seek.js';
import { formatProtocol, formatSeekTable } from '../report.js';
import { seekRunSchema } from '../runs.js';
import { openMeasurePage } from './page.js';
import {
  createOutput,
  type MeasureOutput,
  type MeasureRequest,
} from './session.js';

const runName = 'seek.json';

const recordRun = async (request: MeasureRequest, output: MeasureOutput) => {
  const page = await openMeasurePage(request.device);
  try {
    const decoy =
      request.doubleMs > 0
        ? `, each ${request.doubleMs} ms after a seek to another far frame`
        : '';
    console.log(
      `Seeking ${request.seeks} times to far frames while playing, seed ${request.seed}${decoy}`,
    );
    output.write(
      runName,
      await page.callText({
        name: 'seek',
        seeks: request.seeks,
        seed: request.seed,
        startSeconds: request.startSeconds,
        doubleMs: request.doubleMs,
      }),
    );
  } finally {
    page.close();
  }
};

export const runSeek = async (request: MeasureRequest) => {
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRun(request, output);
  }
  const run = seekRunSchema.parse(JSON.parse(output.read(runName)));
  const report = [
    formatSeekTable(analyzeSeek(run)),
    '',
    formatProtocol([run.protocol]),
  ].join('\n');
  output.write('report.md', `${report}\n`);
  console.log(report);
};
