import { formatProtocol } from '../report.js';
import { type VoiceRun, voiceRunSchema } from '../voiceRun.js';
import { openMeasurePage } from './page.js';
import { createOutput, type MeasureRequest } from './session.js';

const runName = 'voice.json';

const quote = (texts: string[]) =>
  texts.map((text) => `"${text}"`).join(' ') || 'no text';

const formatRow = (row: VoiceRun['before']) =>
  `${quote(row.texts)}; the button "${row.button}" ${row.enabled ? 'enabled' : 'disabled'}`;

type VoiceStep = VoiceRun['steps'][number];

const findStep = (run: VoiceRun, kind: VoiceStep['kind']) =>
  run.steps.find((step) => step.kind === kind);

const formatAt = (step: VoiceStep | undefined) =>
  step === undefined ? 'never' : `${Math.round(step.atMs)} ms`;

const formatDialog = (run: VoiceRun) => {
  if (!run.before.enabled) {
    return ['| Start | not tapped: the button is disabled |'];
  }
  const answer = findStep(run, 'answer');
  const asked = run.keep ? ', asked to keep' : '';
  return [
    `| From the click on Start | the room heard from ${formatAt(findStep(run, 'quiet'))}, singing from ${formatAt(findStep(run, 'singing'))}, the answer at ${formatAt(answer)} |`,
    `| The answer | ${answer ? quote(answer.texts) : 'none'} |`,
    `| The dialog offered | ${run.offered.join(', ') || 'nothing'} |`,
    `| Closed with | ${run.closedWith ?? 'nothing'}${asked} |`,
    `| The row after | ${run.after ? formatRow(run.after) : 'not read'} |`,
  ];
};

const formatReport = (run: VoiceRun) =>
  [
    '| Step | Result |',
    '| --- | --- |',
    `| The row before | ${formatRow(run.before)} |`,
    ...formatDialog(run),
    ...(run.failed === undefined
      ? []
      : [`| A step that failed | ${run.failed} |`]),
    '',
    formatProtocol([run.protocol]),
  ].join('\n');

export const runVoice = async (request: MeasureRequest) => {
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    const closing = request.keep
      ? 'keeping what it measures'
      : 'cancelling what it measures';
    console.log(
      `Setting the voice level through the audio settings with the song at -120 dB, ${closing}: sing at the device when the dialog says Sing, or stay silent for its answer to no singing`,
    );
    const page = await openMeasurePage(request.device);
    try {
      output.write(
        runName,
        await page.callText({ name: 'voiceLevel', keep: request.keep }),
      );
    } finally {
      page.close();
    }
  }
  const report = formatReport(
    voiceRunSchema.parse(JSON.parse(output.read(runName))),
  );
  output.write('report.md', `${report}\n`);
  console.log(report);
};
