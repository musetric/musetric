import { dirname, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type ProvidedContext } from 'vitest';
import { startVitest } from 'vitest/node';

const commands = [
  'timing',
  'delay',
  'sound',
  'cursor',
  'failure',
  'seek',
  'frame',
  'gestures',
  'presses',
  'tries',
  'plays',
  'load',
  'answers',
  'monitor',
  'voice',
  'speaker',
  'cleaning',
] as const;

type MeasureCommand = (typeof commands)[number];

type MonitoringOutput =
  'speaker' | 'wired' | 'usb' | 'usbHeadset' | 'bluetooth' | 'hdmi' | 'other';

type DeviceKind = 'android' | 'chrome' | 'desktop' | 'mac' | 'iphone';

type MeasureRequest = {
  command: MeasureCommand;
  device: {
    kind: DeviceKind;
    serial?: string;
    packageId?: string;
    port: number;
    projectId?: number;
  };
  outDir: string;
  reanalyze: boolean;
  summaryOnly: boolean;
  calibrate: boolean;
  takeOnly: boolean;
  noSignal: boolean;
  estimate: boolean;
  unheard: boolean;
  over: boolean;
  seconds: number;
  cycles: number;
  seeks: number;
  seed: number;
  doubleMs: number;
  tempos: number[];
  gaps: number[];
  forget: boolean;
  startSeconds: number;
  takeSeconds: number;
  loopSeconds: number;
  turns: number;
  semitones: number;
  octave: number;
  takes: number;
  volumeDb: number;
  signal?: string;
  record: boolean;
  level: number;
  route?: MonitoringOutput;
  mostDelayMs?: number;
  stallSeconds?: number;
  stallMs: number;
  keep: boolean;
  plug: boolean;
};

declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface ProvidedContext {
    measureRequest?: MeasureRequest;
  }
}

const usage = `usage: pnpm --filter @musetric/measure measure:<timing|delay|sound|cursor|failure|seek|frame|gestures|presses|tries|plays|load|answers|monitor|voice|speaker|cleaning> [options]

  measure:timing   the playhead against the heard metronome click, and the take against the beats
  measure:delay    how far the voice line, the spectrogram and the newest audio trail the playhead
  measure:sound    the take against the browser path on a played synthetic file, and gaps in a long take
  measure:cursor   the shown cursor through Play, Stop, seeks, a drag and a loop: steps back, stalls and jumps
  measure:failure  a fault thrown in the player during a take: the notice, the stop and the take on the host
  measure:seek     seeks to far frames while playing: the time to the first sound and the range requests of the stems
  measure:frame    the spectrogram's frames while playing and during a swipe of the progress bar, and the swipe's screens against the ruler
  measure:gestures presses, drags, flicks, pinches, the wheel and keys on every view: what the song and the views did against the rules of the player
  measure:presses  Play, Stop and Record pressed fast and after a rest, a take held, moved and sought, a busy page in a take, seeks in a loop: how the player ended and what the host keeps
  measure:tries    tries of a loop through its buttons, the first kept in the recording during play: the notice the page shows, Play after Stop, the pieces on the host
  measure:plays    Play tapped at gaps after the last Stop: the time from the tap to the cursor's first move, the first frame heard
  measure:load     a loop played for --turns turns: the longest callback of the native engine at each turn and in the middle of each pass
  measure:answers  the page's stored answers to its first-time questions; with --forget, the question about headphones is asked again
  measure:monitor  the voice in the headphones while the song plays: its delay, reopenings, silences, gaps and levels, read from the native engine
  measure:voice    the voice level set through the audio settings as the user does: the row, the dialog's answer and its time, the row after
  measure:speaker  a take tapped on a phone's speaker, and with --plug another in the headphones plugged in during it: whether each piece on the host is marked as heard with the song
  measure:cleaning a take on a phone's speaker, a second while the host cleans the first, then Play until every cleaning ends: the output's underruns, the input frames lost, the microphone's overruns and the callback times of each, read from the native app

  timing, delay and sound play aloud; the others turn the page's output down to -120 dB, never 0, before every Play and take, and stop if it is not there

options
  --device <android|chrome|desktop|mac|iphone>  the page to drive (default: android)
  --serial <serial>                  the phone, when adb sees several
  --package <id>                     Android app package (default: com.musetric.client.dev)
  --port <n>                         the debugging port, not for the mac, whose build connects to 9336 (default: 9333, 9334, 9335, 9333 by device)
  --project <id>                     the project to open first (default: the one open in the page)
  --out <dir>                        where runs and report.md go (default: tmp/measure/<command>)
  --reanalyze                        analyze the runs already in --out, without a device
  --summary-only                     timing: keep only numerical summaries, not recorded samples
  --calibrate                        timing, delay and sound: calibrate first, which plays aloud, instead of using the stored calibration
  --seconds <n>                      take length for timing, delay, speaker and cleaning, the time to the fault for failure (default: 20)
  --tempos <a,b>                     timing tempos; load: its one tempo (default: 1)
  --gaps <a,b>                       plays: the gaps in seconds after the last Stop, each tapped once a cycle (default: 1,3,10,20,35,45)
  --forget                           answers: forget the answer about headphones
  --start <seconds>                  where delay, sound and failure takes, the cursor events, the seeks, the frames, the gestures, the presses and the loop start in the song (default: 30)
  --cycles <n>                       cursor, frame, gestures, presses and plays: how many times the events repeat; tries: how many tries (default: 3)
  --loop <seconds>                   tries and load: the loop's length (default: 4)
  --turns <n>                        load: how many turns of the loop (default: 15)
  --semitones <n>                    load: the key's shift (default: 0)
  --octave <-1|0|1>                  load: the voice's octave (default: 0)
  --takes <0|1|2>                    load: synthetic takes put into a temporary recording, one sounding at the loop's start, one across its end (default: 0)
  --seeks <n>                        seek: how many far seeks (default: 20)
  --seed <n>                         seek: the seed of the targets, the same seed seeks to the same frames (default: 1)
  --double <ms>                      seek: first seek to another far frame this many ms before each seek (default: 0, none)
  --take-seconds <n>                 the sound take with the song (default: 60)
  --take-only                        sound: only the take with the song, without the file comparison
  --unheard                          timing: leave the measure capture closed during a native take, to compare the take without it
  --over                             timing: lay the take over an earlier take of the same span, for the take's end over earlier audio
  --volume <dB>                      gain of the file the PC plays (default: 0)
  --signal <wav>                     a file to play instead of the generated one
  --no-signal                        delay: play no file, so that only the newest audio and the microphone's chunks are measured, silently
  --estimate                         timing, delay and sound: go on with the app's estimate of the latency where no calibration is stored
  --record                           monitor: record a take while the voice is on, and report how far its newest audio trails the playhead
  --level <n>                        monitor: the level of the voice, 0 to 64 (default: 1)
  --route <kind>                     monitor: answer this kind for every output instead of the phone, one of speaker, wired, usb, usbHeadset, bluetooth, hdmi, other
  --most-delay <ms>                  monitor: hear a voice up to this late instead of the app's 60 ms, for a phone whose voice the app refuses as late
  --stall <seconds>                  monitor: make the voice's input read late this many seconds after it opens, as a stall of the phone's DSP does
  --stall-ms <ms>                    monitor: how late the stalled input reads from then on (default: 65)
  --keep                             voice: tap Keep where the dialog offers it, instead of Cancel
  --plug                             speaker: wait for headphones plugged in during the first take, then tap a second take in them`;

const monitoringOutputs: readonly MonitoringOutput[] = [
  'speaker',
  'wired',
  'usb',
  'usbHeadset',
  'bluetooth',
  'hdmi',
  'other',
];
const aloud: readonly MeasureCommand[] = ['timing', 'delay', 'sound'];
const devices: readonly DeviceKind[] = [
  'android',
  'chrome',
  'desktop',
  'mac',
  'iphone',
];
const defaultPorts: Record<DeviceKind, number> = {
  android: 9333,
  chrome: 9334,
  desktop: 9335,
  mac: 9336,
  iphone: 9333,
};

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const parseOptions = (argv: string[]) => {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        device: { type: 'string', default: 'android' },
        serial: { type: 'string' },
        package: { type: 'string' },
        port: { type: 'string' },
        project: { type: 'string' },
        out: { type: 'string' },
        reanalyze: { type: 'boolean', default: false },
        'summary-only': { type: 'boolean', default: false },
        calibrate: { type: 'boolean', default: false },
        'take-only': { type: 'boolean', default: false },
        'no-signal': { type: 'boolean', default: false },
        estimate: { type: 'boolean', default: false },
        unheard: { type: 'boolean', default: false },
        over: { type: 'boolean', default: false },
        seconds: { type: 'string', default: '20' },
        cycles: { type: 'string', default: '3' },
        seeks: { type: 'string', default: '20' },
        seed: { type: 'string', default: '1' },
        double: { type: 'string', default: '0' },
        tempos: { type: 'string', default: '1' },
        gaps: { type: 'string', default: '1,3,10,20,35,45' },
        forget: { type: 'boolean', default: false },
        start: { type: 'string', default: '30' },
        'take-seconds': { type: 'string', default: '60' },
        loop: { type: 'string', default: '4' },
        turns: { type: 'string', default: '15' },
        semitones: { type: 'string', default: '0' },
        octave: { type: 'string', default: '0' },
        takes: { type: 'string', default: '0' },
        volume: { type: 'string', default: '0' },
        signal: { type: 'string' },
        record: { type: 'boolean', default: false },
        level: { type: 'string', default: '1' },
        route: { type: 'string' },
        'most-delay': { type: 'string' },
        stall: { type: 'string' },
        'stall-ms': { type: 'string', default: '65' },
        keep: { type: 'boolean', default: false },
        plug: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${reason}\n\n${usage}`, { cause: error });
  }
};

type MeasureOptions = ReturnType<typeof parseOptions>['values'];

const readRoute = (command: MeasureCommand, values: MeasureOptions) => {
  const route = monitoringOutputs.find(
    (candidate) => candidate === values.route,
  );
  if (values.route !== undefined && !route) {
    throw new Error(`--route takes one of ${monitoringOutputs.join(', ')}`);
  }
  if (
    command !== 'monitor' &&
    (values.route !== undefined ||
      values['most-delay'] !== undefined ||
      values.stall !== undefined ||
      values.record)
  ) {
    throw new Error(
      '--route, --most-delay, --stall and --record are for monitor',
    );
  }
  return route;
};

const checkCommandOptions = (
  command: MeasureCommand,
  values: MeasureOptions,
) => {
  if (values['summary-only'] && (command !== 'timing' || values.reanalyze)) {
    throw new Error('--summary-only is for a new timing run');
  }
  if (values.calibrate && !aloud.includes(command)) {
    throw new Error(
      `measure:${command} plays nothing aloud and uses no calibration: --calibrate is for timing, delay and sound`,
    );
  }
  if (values.over && command !== 'timing') {
    throw new Error(
      '--over is for timing, the only command that ends a take at Stop',
    );
  }
  if (values.unheard && command !== 'timing') {
    throw new Error(
      '--unheard is for timing, the only command that hears a take',
    );
  }
  const owned = [
    ['forget', values.forget, 'answers'],
    ['keep', values.keep, 'voice'],
    ['plug', values.plug, 'speaker'],
  ] as const;
  for (const [flag, given, owner] of owned) {
    if (given && command !== owner) {
      throw new Error(`--${flag} is for ${owner}`);
    }
  }
};

const readRequest = (argv: string[]): MeasureRequest => {
  const { values, positionals } = parseOptions(argv);
  const command = commands.find((candidate) => candidate === positionals[0]);
  const kind = devices.find((candidate) => candidate === values.device);
  if (!command || !kind) throw new Error(usage);
  if (
    values.package !== undefined &&
    (kind !== 'android' ||
      !/^[a-zA-Z]\w*(\.[a-zA-Z]\w*)+$/.test(values.package))
  ) {
    throw new Error('--package takes an Android package identifier');
  }
  checkCommandOptions(command, values);
  const route = readRoute(command, values);
  if (kind === 'mac' && values.port !== undefined) {
    throw new Error(
      '--device mac takes no --port: the page of its measure build connects to 9336',
    );
  }
  return {
    command,
    device: {
      kind,
      serial: values.serial,
      packageId: values.package,
      port: Number(values.port ?? defaultPorts[kind]),
      projectId:
        values.project === undefined ? undefined : Number(values.project),
    },
    outDir: resolve(values.out ?? resolve(packageRoot, 'tmp/measure', command)),
    reanalyze: values.reanalyze,
    summaryOnly: values['summary-only'],
    calibrate: values.calibrate,
    takeOnly: values['take-only'],
    noSignal: values['no-signal'],
    estimate: values.estimate,
    unheard: values.unheard,
    over: values.over,
    seconds: Number(values.seconds),
    cycles: Number(values.cycles),
    seeks: Number(values.seeks),
    seed: Number(values.seed),
    doubleMs: Number(values.double),
    tempos: values.tempos.split(',').map(Number),
    gaps: values.gaps.split(',').map(Number),
    forget: values.forget,
    startSeconds: Number(values.start),
    takeSeconds: Number(values['take-seconds']),
    loopSeconds: Number(values.loop),
    turns: Number(values.turns),
    semitones: Number(values.semitones),
    octave: Number(values.octave),
    takes: Number(values.takes),
    volumeDb: Number(values.volume),
    signal: values.signal === undefined ? undefined : resolve(values.signal),
    record: values.record,
    level: Number(values.level),
    route,
    mostDelayMs:
      values['most-delay'] === undefined
        ? undefined
        : Number(values['most-delay']),
    stallSeconds: values.stall === undefined ? undefined : Number(values.stall),
    stallMs: Number(values['stall-ms']),
    keep: values.keep,
    plug: values.plug,
  };
};

const devNull = new Writable({
  write: (_chunk, _encoding, callback) => callback(),
});

type MeasureReporterLog = { content: string; type: string };

const measureReporter = {
  onUserConsoleLog: (log: MeasureReporterLog) => {
    const stream = log.type === 'stderr' ? process.stderr : process.stdout;
    stream.write(log.content + '\n');
  },
};

const runMeasure = async (provide: Partial<ProvidedContext>) => {
  const vitest = await startVitest(
    ['measure.measure'],
    {
      config: resolve(packageRoot, 'vitest.measure.config.ts'),
      watch: false,
      reporters: [measureReporter],
      provide,
    },
    undefined,
    { stdout: devNull, stderr: devNull },
  );
  const failures = vitest.state
    .getTestModules()
    .flatMap((module) => [
      ...module.errors(),
      ...[...module.children.allTests()].flatMap(
        (test) => test.result().errors ?? [],
      ),
    ]);
  await vitest.close();
  if (failures.length > 0) {
    throw new Error(failures.map((failure) => failure.message).join('; '));
  }
};

try {
  await runMeasure({ measureRequest: readRequest(process.argv.slice(2)) });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
