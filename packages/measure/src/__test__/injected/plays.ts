import { isPlaying } from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import { findPlayButton, tapAt } from './controls.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { setOutput } from './output.js';
import { type ProtocolTraffic, watchProtocol } from './protocol.js';
import { epochNow, wait } from './samples.js';

const moveTimeoutMs = 5000;

const watchClick = (button: Element) => {
  const clicked = Promise.withResolvers<number>();
  const listener = (event: Event) => {
    if (event.target instanceof Node && button.contains(event.target)) {
      clicked.resolve(epochNow());
    }
  };
  document.addEventListener('click', listener, { capture: true });
  return {
    clicked: clicked.promise,
    stop: () => {
      document.removeEventListener('click', listener, { capture: true });
    },
  };
};

const waitForMove = async (
  readPosition: () => number,
  from: number,
  since: number,
) =>
  new Promise<number | undefined>((resolve) => {
    const look = () => {
      const now = epochNow();
      if (readPosition() > from) {
        resolve(now);
      } else if (now - since > moveTimeoutMs) {
        resolve(undefined);
      } else {
        requestAnimationFrame(look);
      }
    };
    requestAnimationFrame(look);
  });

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
  // The last Stop of this page, so that the first Play of the next call knows its gap.
  let lastStopAt: number | undefined = undefined;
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
      lastStopAt = epochNow();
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
      if (lastStopAt === undefined) {
        player.seek(startFrame, 'player');
        await playFor(options.playSeconds * 1000);
      }
      for (const gapSeconds of options.gapsSeconds) {
        await setOutput(hooks, 'silent');
        player.seek(startFrame, 'player');
        const stoppedAt = lastStopAt ?? epochNow();
        await wait(Math.max(0, stoppedAt + gapSeconds * 1000 - epochNow()));
        const from = readPosition();
        const moment: PlayMoment = { gapMs: epochNow() - stoppedAt };
        plays.push(moment);
        const playing = store.subscribe(isPlaying, (value) => {
          if (value) {
            moment.playingAt ??= epochNow();
          }
        });
        const button = findPlayButton();
        const click = watchClick(button);
        const tapped = input(tapAt(button));
        moment.clickedAt = await Promise.race([
          click.clicked,
          tapped.then(() => undefined),
        ]);
        click.stop();
        if (moment.clickedAt !== undefined) {
          moment.gapMs = moment.clickedAt - stoppedAt;
          moment.movedAt = await waitForMove(
            readPosition,
            from,
            moment.clickedAt,
          );
        }
        playing();
        await tapped;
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
