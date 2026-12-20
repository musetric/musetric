import { bindFreshTake } from './bindFresh.js';
import { type watchFreshSettings } from './freshSettings.js';
import { type PageHooks } from './hooks.js';
import { setOutput } from './output.js';
import { epochNow, wait } from './samples.js';
import {
  type CursorAtStop,
  type TakeProbe,
  type TemporaryTakeSettings,
} from './temporaryTake.js';
import { whileIdle } from './whileIdle.js';

const seekSettleMs = 300;
const underLeadSeconds = 0.5;
const underTailSeconds = 3;
const streamSettleMs = 2500;

type RunOptions = {
  hooks: PageHooks;
  settings: TemporaryTakeSettings;
  prepare: () => void;
  watch?: ReturnType<typeof watchFreshSettings>;
  nonce?: string;
  probe?: TakeProbe;
};

const recordUnder = async (options: RunOptions) => {
  const { hooks, settings } = options;
  const { engine } = hooks;
  const lead = Math.round(
    underLeadSeconds * engine.opened.sampleRate * settings.tempo,
  );
  engine.player.seek(Math.max(0, settings.startFrame - lead), 'player');
  await wait(seekSettleMs);
  try {
    await setOutput(hooks, settings.output);
    await engine.player.record(settings.projectId);
    await wait((settings.seconds + underTailSeconds) * 1000);
  } finally {
    await engine.player.stop();
  }
  await wait(streamSettleMs);
};

const startFresh = async (options: RunOptions) => {
  const { hooks, settings, nonce } = options;
  const { engine } = hooks;
  if (
    !nonce ||
    !engine.player.measureRecord ||
    settings.freshStopVersion === undefined
  )
    throw new Error('The fresh take capability is unavailable');
  return engine.player.measureRecord(
    settings.projectId,
    settings.freshStopVersion,
    async (takeId) => {
      await bindFreshTake(nonce, takeId);
    },
  );
};

const prepareFresh = async (options: RunOptions) => {
  const { hooks, settings, prepare, watch } = options;
  const { engine } = hooks;
  if (
    !watch ||
    settings.freshStopVersion === undefined ||
    !engine.player.measureStopVersion
  )
    throw new Error('The fresh take capability is unavailable');
  const cancelled = () =>
    engine.player.measureStopVersion?.() !== settings.freshStopVersion;
  await whileIdle(
    engine,
    async () => {
      watch.apply(() => {
        prepare();
        engine.player.seek(settings.startFrame, 'player');
      });
      await wait(seekSettleMs);
    },
    undefined,
    cancelled,
  );
  watch.assertStable();
  await whileIdle(
    engine,
    async () => setOutput(hooks, settings.output),
    undefined,
    cancelled,
  );
  watch.assertStable();
};

const stopTake = async (
  options: RunOptions,
  stopFresh?: () => Promise<boolean>,
) => {
  if (!options.settings.fresh) return options.hooks.engine.player.stop();
  if (stopFresh && !(await stopFresh()))
    throw new Error('The fresh take was interrupted');
};

export const runTake = async (
  options: RunOptions,
): Promise<Omit<CursorAtStop, 'restFrame'>> => {
  const { hooks, settings, prepare, watch, probe } = options;
  const { engine } = hooks;
  if (settings.fresh) await prepareFresh(options);
  else {
    prepare();
    if (settings.under) await recordUnder(options);
    engine.player.seek(settings.startFrame, 'player');
    await wait(seekSettleMs);
  }
  let stopProbe: (() => void) | undefined = undefined;
  let stopFresh: (() => Promise<boolean>) | undefined = undefined;
  const stopped = { epochMs: 0, frame: 0 };
  try {
    if (settings.fresh) stopFresh = await startFresh(options);
    else {
      await setOutput(hooks, settings.output);
      await engine.player.record(settings.projectId);
    }
    hooks.notifyStarted();
    stopProbe = probe?.();
    await (settings.during?.() ?? wait(settings.seconds * 1000));
    watch?.assertStable();
  } finally {
    stopped.epochMs = epochNow();
    stopped.frame = engine.position.read();
    try {
      await stopTake(options, stopFresh);
    } finally {
      stopProbe?.();
    }
  }
  return stopped;
};
