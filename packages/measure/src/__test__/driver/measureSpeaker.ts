import { formatProtocol } from '../report.js';
import { type SpeakerRun, speakerRunSchema } from '../speakerRun.js';
import { openMeasurePage } from './page.js';
import {
  createOutput,
  type MeasureOutput,
  type MeasureRequest,
} from './session.js';

const runName = 'speaker.json';

const recordRun = async (request: MeasureRequest, output: MeasureOutput) => {
  console.log(
    request.plug
      ? `Tapping Record with the song at -120 dB: plug headphones in while the first take records, then a second take of ${request.seconds} s is tapped in them`
      : `Tapping Record for a take of ${request.seconds} s with the song at -120 dB, on the output in use`,
  );
  const page = await openMeasurePage(request.device);
  try {
    output.write(
      runName,
      await page.callText({
        name: 'speaker',
        projectId: page.projectId,
        seconds: request.seconds,
        plug: request.plug,
      }),
    );
  } finally {
    page.close();
  }
};

const endings: Record<SpeakerRun['takes'][number]['endedBy'], string> = {
  stop: 'ended by Stop',
  output: 'ended by the output that took over',
  refused: 'refused',
};

const formatReport = (run: SpeakerRun) => {
  const toSeconds = (frames: number) => (frames / run.sampleRate).toFixed(2);
  const takes = run.takes.map((take, index) => {
    const notice = take.notice === '' ? 'no notice' : `"${take.notice}"`;
    return `| Take ${index + 1} | on ${take.output}, ${endings[take.endedBy]} after ${take.seconds.toFixed(1)} s; ${notice} |`;
  });
  const pieces = run.pieces.map(
    (piece) =>
      `| A piece at ${toSeconds(piece.songStartFrame)} s, ${toSeconds(piece.frameCount)} s long | ${piece.songReachesMicrophone ? 'heard with the song' : 'heard without the song'} |`,
  );
  const skipped = run.calibrationSkipped
    ? ['| Calibration | skipped as its Skip does |']
    : [];
  return [
    '| Step | Result |',
    '| --- | --- |',
    ...skipped,
    ...takes,
    ...(pieces.length > 0 ? pieces : ['| Pieces on the host | none |']),
    ...(run.failed === undefined
      ? []
      : [`| A step that failed | ${run.failed} |`]),
    '',
    formatProtocol([run.protocol]),
  ].join('\n');
};

export const runSpeaker = async (request: MeasureRequest) => {
  if (Number.isNaN(request.seconds) || request.seconds <= 0) {
    throw new Error('--seconds takes a positive length of a take');
  }
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRun(request, output);
  }
  const report = formatReport(
    speakerRunSchema.parse(JSON.parse(output.read(runName))),
  );
  output.write('report.md', `${report}\n`);
  console.log(report);
};
