import { analyzeCursor } from '../analysis/cursor.js';
import { formatCursorTable, formatProtocol } from '../report.js';
import { calibrationSchema, cursorRunSchema } from '../runs.js';
import { formatPageInput } from './input.js';
import { openMeasurePage } from './page.js';
import {
  createOutput,
  formatSetup,
  type MeasureOutput,
  type MeasureRequest,
} from './session.js';

const runName = 'cursor.json';
const latencyName = 'latency.json';

const recordRun = async (request: MeasureRequest, output: MeasureOutput) => {
  const page = await openMeasurePage(request.device);
  try {
    console.log(
      `Running the cursor's events ${request.cycles} times from ${request.startSeconds} s`,
    );
    output.write(
      runName,
      await page.callText({
        name: 'cursor',
        cycles: request.cycles,
        startSeconds: request.startSeconds,
      }),
    );
    output.write(latencyName, await page.callText({ name: 'latency' }));
  } finally {
    page.close();
  }
};

export const runCursor = async (request: MeasureRequest) => {
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRun(request, output);
  }
  const run = cursorRunSchema.parse(JSON.parse(output.read(runName)));
  const latency = calibrationSchema.shape.latency.parse(
    JSON.parse(output.read(latencyName)),
  );
  const report = [
    formatCursorTable(analyzeCursor(run), run.protocol.loopTurns),
    '',
    formatSetup(latency),
    formatProtocol([run.protocol]),
    ...formatPageInput(request.device.kind),
  ].join('\n');
  output.write('report.md', `${report}\n`);
  console.log(report);
};
