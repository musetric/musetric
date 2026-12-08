import { formatProtocol, formatSigned } from '../report.js';
import { type TriesRun, triesRunSchema } from '../runs.js';
import { openMeasurePage } from './page.js';
import {
  createOutput,
  type MeasureOutput,
  type MeasureRequest,
} from './session.js';

const runName = 'tries.json';

const recordRun = async (request: MeasureRequest, output: MeasureOutput) => {
  console.log(
    `Recording ${request.cycles} tries of a ${request.loopSeconds} s loop from ${request.startSeconds} s, then putting the first into the recording during play`,
  );
  const page = await openMeasurePage(request.device);
  try {
    output.write(
      runName,
      await page.callText({
        name: 'tries',
        projectId: page.projectId,
        startSeconds: request.startSeconds,
        loopSeconds: request.loopSeconds,
        tries: request.cycles,
      }),
    );
  } finally {
    page.close();
  }
};

type Moments = TriesRun['afterInsert'];

const formatPlayer = (moments: Moments, sampleRate: number) => {
  if (moments.length === 0) {
    return 'not watched';
  }
  const [first] = moments;
  const last = moments[moments.length - 1];
  const shown = moments.find((moment) => moment[4] !== '');
  const songMs = ((last[1] - first[1]) / sampleRate) * 1000;
  const notice = shown
    ? `the page showed "${shown[4]}" after ${Math.round(shown[0])} ms`
    : 'no notice';
  const playing = last[2] === 1 ? 'playing' : 'not playing';
  return `the cursor went ${Math.round(songMs)} ms of the song in ${Math.round(last[0])} ms; ${playing} at the end, player ${last[3]}; ${notice}`;
};

const formatReplay = (
  error: string | undefined,
  moments: Moments,
  sampleRate: number,
) =>
  error === undefined
    ? formatPlayer(moments, sampleRate)
    : `Play failed: ${error}; ${formatPlayer(moments, sampleRate)}`;

const formatLatencySource = (run: TriesRun) => {
  if (run.latencySource === undefined) {
    return '';
  }
  const skipped =
    run.calibrationSkipped === true
      ? ', the calibration skipped as its Skip does'
      : '';
  return `; latency ${run.latencySource}${skipped}`;
};

const formatReopen = (run: TriesRun) => {
  if (run.reopened.length === 0) {
    return [];
  }
  const watched = formatPlayer(run.reopened, run.sampleRate);
  const opened =
    run.reopenError === undefined ? watched : `${run.reopenError}; ${watched}`;
  const replay =
    run.reopenReplay.length === 0
      ? 'not tapped: the page is not on the project'
      : formatReplay(run.reopenReplayError, run.reopenReplay, run.sampleRate);
  return [
    `| The project left and opened again | ${opened} |`,
    `| Play after opening again | ${replay} |`,
  ];
};

const formatReport = (run: TriesRun) => {
  const toMs = (frames: number) => (frames / run.sampleRate) * 1000;
  const fromLoop = (frame: number) =>
    `${formatSigned(toMs(frame - run.fromFrame), 0)} ms`;
  const tries = run.tries.map(
    (tried) =>
      `#${tried.number} at ${fromLoop(tried.startFrame)}, ${Math.round(toMs(tried.frameCount))} ms, ended ${Math.round(tried.endedMs)} ms after the first press`,
  );
  const tapped =
    run.playingAtInsert === true ? 'while playing' : 'while stopped';
  const insert =
    run.inserted === undefined
      ? 'not tried'
      : `${run.inserted ? 'the loop closed' : 'the loop stayed open'} ${Math.round(run.insertMs ?? 0)} ms after the tap on the button that keeps it, tapped ${tapped}`;
  const pieces = run.pieces.map(
    (piece) =>
      `at ${fromLoop(piece.songStartFrame)}, ${Math.round(toMs(piece.frameCount))} ms, tempo ${piece.tempo}`,
  );
  const listed = `${pieces.length}: ${pieces.join('; ') || 'none'}`;
  const replay = formatReplay(run.replayError, run.replay, run.sampleRate);
  return [
    '| Step | Result |',
    '| --- | --- |',
    `| The loop | ${Math.round(toMs(run.fromFrame))} ms to ${Math.round(toMs(run.toFrame))} ms of the song, at tempo 1${formatLatencySource(run)} |`,
    `| Tries | ${run.tries.length} of ${run.asked}: ${tries.join('; ') || 'none'} |`,
    `| The first try into the recording | ${insert} |`,
    `| After it | ${formatPlayer(run.afterInsert, run.sampleRate)} |`,
    `| Play after Stop | ${replay} |`,
    `| Pieces of the recording on the host, from the loop's start | ${run.piecesError ?? listed} |`,
    ...formatReopen(run),
    ...(run.failed === undefined
      ? []
      : [`| A step that failed | ${run.failed} |`]),
    ...(run.stopError === undefined
      ? []
      : [`| Stop failed | ${run.stopError} |`]),
    '',
    formatProtocol([run.protocol]),
  ].join('\n');
};

export const runTries = async (request: MeasureRequest) => {
  if (!(request.cycles >= 1 && request.loopSeconds > 0)) {
    throw new Error('--cycles takes 1 try or more, --loop a positive length');
  }
  const output = createOutput(request.outDir);
  if (!request.reanalyze) {
    await recordRun(request, output);
  }
  const report = formatReport(
    triesRunSchema.parse(JSON.parse(output.read(runName))),
  );
  output.write('report.md', `${report}\n`);
  console.log(report);
};
