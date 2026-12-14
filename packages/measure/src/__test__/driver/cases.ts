import { z } from 'zod';
import { type MeasureCall } from '../calls.js';
import { type MeasurePage, openMeasurePage } from './page.js';
import { type MeasureOutput, type MeasureRequest } from './session.js';

const runName = 'runs.json';

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

type PlayedCase<Run> = {
  name: string;
  runs: Run[];
  failed: string[];
};

const playCase = async (
  page: MeasurePage,
  played: PlayedCase<unknown>,
  call: MeasureCall,
) => {
  try {
    played.runs.push(JSON.parse(await page.callText(call)));
  } catch (error) {
    played.failed.push(describe(error));
  }
};

export type CaseCall = { name: string; call: MeasureCall };

export const recordCases = async (
  request: MeasureRequest,
  output: MeasureOutput,
  createCalls: (projectId: number) => CaseCall[],
) => {
  const page = await openMeasurePage(request.device);
  try {
    const calls = createCalls(page.projectId);
    const played = calls.map((item): PlayedCase<unknown> => ({
      name: item.name,
      runs: [],
      failed: [],
    }));
    for (let cycle = 1; cycle <= request.cycles; cycle += 1) {
      for (const [index, item] of calls.entries()) {
        await playCase(page, played[index], item.call);
        output.write(runName, JSON.stringify(played));
      }
      console.log(`Round ${cycle} of ${request.cycles} done`);
    }
    await page.reload();
  } finally {
    page.close();
  }
};

export const readCases = <Run>(
  output: MeasureOutput,
  runSchema: z.ZodType<Run>,
): PlayedCase<Run>[] =>
  z
    .array(
      z.object({
        name: z.string(),
        runs: z.array(runSchema),
        failed: z.array(z.string()),
      }),
    )
    .parse(JSON.parse(output.read(runName)));

export const judgeCase = <Run>(
  played: PlayedCase<Run>,
  findFaults: (run: Run) => (string | undefined)[],
) => {
  const faults = played.runs.flatMap((run) => {
    const found = findFaults(run).filter((fault) => fault !== undefined);
    return found.length > 0 ? [found.join(', ')] : [];
  });
  const wrong = [...played.failed, ...faults];
  const count = played.runs.length + played.failed.length;
  return {
    right: `${count - wrong.length} of ${count}`,
    differed: [...new Set(wrong)].join('; '),
  };
};
