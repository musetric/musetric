import {
  type EngineState,
  isPlaying,
  type PictureFrames,
} from '@musetric/engine';
import { engine } from '../engine/engine.js';
import { type DeviceBridge, readDeviceBridge } from './deviceBridge.js';
import { pageLog } from './pageLog.js';

const windowMs = 5_000;
const pageSampleMs = 1_000;
const summaryMs = 60_000;
const lowRate = 30;

const layers = ['page', 'picture', 'screen'] as const;

const wait = async (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const countPageFrames = async (): Promise<number> => {
  const startedAt = performance.now();
  let frames = 0;
  let counting = true;
  const count = () => {
    if (counting) {
      frames += 1;
      requestAnimationFrame(count);
    }
  };
  requestAnimationFrame(count);
  await wait(pageSampleMs);
  counting = false;
  return Math.round((frames * 1000) / (performance.now() - startedAt));
};

const noFrames: PictureFrames = { asked: 0, drawn: 0, slowestMs: 0, spanMs: 0 };

const createPictureCount = () => {
  let count = noFrames;
  let spansPause = true;
  engine.spectrogram.listenToFrames((frames) => {
    if (spansPause) {
      spansPause = false;
      return;
    }
    count = {
      asked: count.asked + frames.asked,
      drawn: count.drawn + frames.drawn,
      slowestMs: Math.max(count.slowestMs, frames.slowestMs),
      spanMs: count.spanMs + frames.spanMs,
    };
  });
  return {
    begin: () => {
      count = noFrames;
      spansPause = true;
    },
    take: (): PictureFrames => {
      const taken = count;
      count = noFrames;
      return taken;
    },
  };
};

const isShown = (state: EngineState) =>
  state.statuses.spectrogram === 'success';

type Rates = {
  page: number;
  picture?: number;
  asked?: number;
  slowestMs?: number;
  screen?: number;
};

const describe = (rates: Rates, device: DeviceBridge | undefined) => {
  const picture =
    rates.picture === undefined
      ? 'no picture'
      : `picture ${rates.picture} (asked ${rates.asked}, slowest ${Math.round(rates.slowestMs ?? 0)} ms)`;
  const screen = rates.screen === undefined ? '' : `, screen ${rates.screen}`;
  const about = device ? `; ${device.readDevice()}` : '';
  return `page ${rates.page}, ${picture}${screen}${about}`;
};

const isSlow = (rates: Rates): boolean =>
  rates.page < lowRate ||
  (rates.picture !== undefined &&
    (rates.picture < lowRate || (rates.screen ?? lowRate) < lowRate));

const describeLayer = (windows: Rates[], layer: (typeof layers)[number]) => {
  const rates = windows.flatMap((window) => window[layer] ?? []);
  if (rates.length === 0) {
    return [];
  }
  const mean = rates.reduce((sum, rate) => sum + rate, 0) / rates.length;
  return [`${layer} ${Math.round(mean)} (lowest ${Math.min(...rates)})`];
};

const summarize = (windows: Rates[]) =>
  layers.flatMap((layer) => describeLayer(windows, layer)).join(', ');

export const logFrames = (): void => {
  const device = readDeviceBridge();
  const pictureCount = createPictureCount();
  let run = 0;

  const measure = async (current: number): Promise<Rates | undefined> => {
    const pictured = isShown(engine.store.get());
    const startedAt = performance.now();
    device?.takeFrameCount();
    const page = await countPageFrames();
    await wait(windowMs - pageSampleMs);
    if (current !== run) {
      return undefined;
    }
    const seconds = (performance.now() - startedAt) / 1000;
    const { asked, drawn, slowestMs, spanMs } = pictureCount.take();
    const pictureSeconds = Math.max(spanMs, 1) / 1000;
    const screen = device?.takeFrameCount();
    const shown = pictured && isShown(engine.store.get());
    return {
      page,
      ...(shown && {
        picture: Math.round(drawn / pictureSeconds),
        asked: Math.round(asked / pictureSeconds),
        slowestMs,
      }),
      screen: screen === undefined ? undefined : Math.round(screen / seconds),
    };
  };

  const follow = async (current: number) => {
    let windows: Rates[] = [];
    let slow = false;
    let toldAt = performance.now();
    pictureCount.begin();
    device?.countFrames(true);
    while (current === run) {
      const rates = await measure(current);
      if (!rates) {
        break;
      }
      windows.push(rates);
      const nowSlow = isSlow(rates);
      if (nowSlow !== slow) {
        pageLog.write(
          `frames a second ${nowSlow ? 'fell' : 'are back'}: ${describe(rates, device)}`,
          nowSlow ? 'warn' : 'info',
        );
        slow = nowSlow;
      }
      if (performance.now() - toldAt >= summaryMs) {
        pageLog.write(
          `frames a second: ${summarize(windows)}; now ${describe(rates, device)}`,
        );
        windows = [];
        toldAt = performance.now();
      }
    }
    if (windows.length > 0) {
      pageLog.write(`frames a second until the end: ${summarize(windows)}`);
    }
  };

  const update = () => {
    run += 1;
    device?.countFrames(false);
    if (
      isPlaying(engine.store.get()) &&
      document.visibilityState === 'visible'
    ) {
      void follow(run);
    }
  };
  engine.store.subscribe(isPlaying, update);
  document.addEventListener('visibilitychange', update);
};
