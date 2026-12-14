import { createPressesCases } from '../pressesCases.js';
import { pressesRunSchema } from '../pressesRun.js';
import { judgeCase, readCases, recordCases } from './cases.js';
import { createOutput, type MeasureRequest } from './session.js';

export const runPresses = async (request: MeasureRequest) => {
  if (request.cycles < 1) {
    throw new Error('--cycles takes 1 or more');
  }
  const cases = createPressesCases(request.startSeconds);
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    console.log(
      `Making ${cases.length} rows of presses ${request.cycles} times each, silent, from ${request.startSeconds} s of the song`,
    );
    await recordCases(request, output, (projectId) =>
      cases.map((item) => ({
        name: item.name,
        call: { name: 'presses', projectId, presses: item.presses },
      })),
    );
  }
  const rows = readCases(output, pressesRunSchema).map((played, index) => {
    const { right, differed } = judgeCase(played, (run) =>
      cases[index].checks.map((check) => check(run)),
    );
    return `| ${played.name} | ${right} | ${differed} |`;
  });
  const report = [
    '| Presses | As the rule says | What differed |',
    '| --- | --- | --- |',
    ...rows,
  ].join('\n');
  output.write('report.md', `${report}\n`);
  console.log(report);
};
