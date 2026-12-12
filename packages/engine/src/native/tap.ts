import { decodeNativeChunk } from '../audioSession/nativeChunk.js';
import { type CapturedChunkListener } from '../audioSession/timedMicrophone.js';
import { type NativeBridge, readClockOffsetMs } from './bridge.js';

type NativeInputTapHolder = 'measure' | 'take';

export type NativeInputTap = {
  hold: (holder: NativeInputTapHolder, held: boolean) => Promise<void>;
};

export const createNativeInputTap = (
  bridge: NativeBridge,
  onCaptured: CapturedChunkListener,
): NativeInputTap => {
  const holders = new Set<NativeInputTapHolder>();
  let clockOffsetMs = 0;
  let tapped = false;

  bridge.listenHeard((buffer) => {
    onCaptured(decodeNativeChunk(buffer, clockOffsetMs).chunk);
  });

  const follow = async () => {
    const wanted = holders.size > 0;
    if (wanted === tapped) {
      return;
    }
    if (wanted) {
      clockOffsetMs = await readClockOffsetMs();
    }
    await bridge.tapInput(wanted);
    tapped = wanted;
  };

  let turning: Promise<unknown> = Promise.resolve();
  const turn = async (step: () => Promise<void>) => {
    const turned = turning.then(step);
    turning = turned.catch(() => undefined);
    await turned;
  };

  bridge.listenEngineOpened(() => {
    turn(async () => {
      tapped = false;
      await follow();
    }).catch((error: unknown) => {
      console.error('The opened native engine did not tap its input', error);
    });
  });

  return {
    hold: async (holder, held) => {
      if (held) {
        holders.add(holder);
      } else {
        holders.delete(holder);
      }
      await turn(follow);
    },
  };
};
