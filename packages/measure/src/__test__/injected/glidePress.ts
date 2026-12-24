import { type Engine, isPlaying } from '@musetric/engine';
import { z } from 'zod';
import {
  type Gesture,
  type GestureRun,
  type GestureSound,
} from '../gestureRun.js';
import { findPlaybackButton } from './controls.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { epochNow, wait } from './samples.js';

const tapMs = 60;

const playheadLineSchema = z.object({
  frameIndex: z.number(),
  rate: z.number(),
});

export const watchSounds = (hooks: PageHooks) => {
  const sounds: GestureSound[] = [];
  const stop = hooks.listenProtocol((entry) => {
    const line =
      entry.channel === 'playhead' &&
      playheadLineSchema.safeParse(entry.message).data;
    if (line) {
      sounds.push({ at: entry.atMs, ...line });
    }
  });
  return { sounds, stop };
};

const describeEndedGlide = (seen: Pick<GestureRun, 'inputs' | 'frames'>) => {
  const since = seen.inputs[seen.inputs.length - 1].at;
  const heldAt = seen.frames.findLast((frame) => frame.held)?.at ?? since;
  const glidedMs = Math.max(0, Math.round(heldAt - since));
  const pressedMs = Math.round(epochNow() - since);
  return `The glide ended ${glidedMs} ms after the release, before the press at ${pressedMs} ms`;
};

export const pressWhileGliding = async (
  engine: Engine,
  gesture: Gesture,
  input: InputBridge['send'],
  seen: Pick<GestureRun, 'inputs' | 'frames'>,
) => {
  const { press, action } = gesture;
  if (!press) {
    return undefined;
  }
  await wait(press.afterMs);
  const { store } = engine;
  if (!store.get().frozen) {
    throw new Error(describeEndedGlide(seen));
  }
  if (press.by === 'space') {
    await input({ kind: 'key', key: 'Space', repeats: 0 });
    return epochNow();
  }
  const button = findPlaybackButton(
    isPlaying(store.get()),
  ).getBoundingClientRect();
  const center = {
    x: button.left + button.width / 2,
    y: button.top + button.height / 2,
  };
  await input({
    kind: 'drag',
    pointer: action.kind === 'drag' ? action.pointer : undefined,
    fingers: [{ from: center, to: center }],
    stillMs: tapMs,
    durationMs: 0,
    stayMs: 0,
  });
  return epochNow();
};
