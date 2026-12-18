import { type Engine, isPlaying } from '@musetric/engine';
import { z } from 'zod';
import { type Gesture, type GestureSound } from '../gestureRun.js';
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

export const pressWhileGliding = async (
  engine: Engine,
  gesture: Gesture,
  input: InputBridge['send'],
) => {
  const { press, action } = gesture;
  if (!press) {
    return undefined;
  }
  await wait(press.afterMs);
  const { store } = engine;
  if (!store.get().frozen) {
    throw new Error('The glide ended before the press');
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
