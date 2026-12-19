import { isPlaying } from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import { findPlayButton, tapAt, tapClicked } from './controls.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { setOutput } from './output.js';
import { type ProtocolTraffic, watchProtocol } from './protocol.js';
import { epochNow, wait } from './samples.js';

const moveTimeoutMs = 5000;

const waitForMove = async (
  position: PageHooks['engine']['position'],
  from: number,
) => {
  const moved = Promise.withResolvers<number>();
  const unsubscribe = position.subscribe((frameIndex) => {
    if (frameIndex > from) {
      moved.resolve(epochNow());
    }
  });
  const movedAt = await Promise.race([
    moved.promise,
    wait(moveTimeoutMs).then(() => undefined),
  ]);
  unsubscribe();
  return movedAt;
};

export type PlayMoment = {
  gapMs: number;
  clickedAt?: number;
  playingAt?: number;
  movedAt?: number;
};

export type PlaysRun = {
  sampleRate: number;
  plays: PlayMoment[];
  protocol: ProtocolTraffic;
};

export const createPlayRuns = (
  hooks: PageHooks,
  input: InputBridge['send'],
) => {
  let pageLastStopAt: number | undefined = undefined;
  return async (options: MeasureCalls['plays']): Promise<PlaysRun> => {
    const { engine } = hooks;
    const { player, store } = engine;
    const readPosition = () => engine.position.read();
    const { sampleRate } = engine.opened;
    const startFrame = Math.round(options.startSeconds * sampleRate);
    const finishProtocol = watchProtocol(hooks);
    const plays: PlayMoment[] = [];
    const stop = async () => {
      await player.stop();
      pageLastStopAt = epochNow();
    };
    const playFor = async (ms: number) => {
      await input(tapAt(findPlayButton()));
      await wait(ms);
      await stop();
    };
    try {
      await setOutput(hooks, 'silent');
      if (isPlaying(store.get())) {
        await stop();
      }
      if (pageLastStopAt === undefined) {
        player.seek(startFrame, 'player');
        await playFor(options.playSeconds * 1000);
      }
      for (const gapSeconds of options.gapsSeconds) {
        await setOutput(hooks, 'silent');
        player.seek(startFrame, 'player');
        const stoppedAt = pageLastStopAt ?? epochNow();
        await wait(Math.max(0, stoppedAt + gapSeconds * 1000 - epochNow()));
        const from = readPosition();
        const moment: PlayMoment = { gapMs: epochNow() - stoppedAt };
        plays.push(moment);
        const playing = store.subscribe(isPlaying, (value) => {
          if (value) {
            moment.playingAt ??= epochNow();
          }
        });
        const tap = await tapClicked(input, findPlayButton());
        moment.clickedAt = tap.clickedAt;
        if (moment.clickedAt !== undefined) {
          moment.gapMs = moment.clickedAt - stoppedAt;
          moment.movedAt = await waitForMove(engine.position, from);
        }
        playing();
        await tap.tapped;
        await wait(options.playSeconds * 1000);
        await stop();
      }
    } finally {
      if (isPlaying(store.get())) {
        await stop();
      }
    }
    return { sampleRate, plays, protocol: await finishProtocol() };
  };
};
