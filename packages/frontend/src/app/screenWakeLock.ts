import { type api } from '@musetric/api';
import { isPlaying, isRecording } from '@musetric/engine';
import { type QueryClient } from '@tanstack/react-query';
import { endpoints } from '../api/index.js';
import { engine } from '../engine/engine.js';

const offlineHoldMs = 5 * 60 * 1000;

type IsWorking = (projects: api.project.Item[] | undefined) => boolean;

const createIsWorking = (): IsWorking => {
  let offline: { downloaded: number; since: number } | undefined = undefined;

  return (projects) => {
    const steps = (projects ?? []).flatMap((project) =>
      Object.values(project.processing.steps),
    );
    const waiting = steps
      .map((step) => step.waiting)
      .find((wait) => wait?.reason === 'offline');
    if (!waiting) {
      offline = undefined;
      return steps.some((step) => step.status === 'processing');
    }
    const downloaded = waiting.download?.downloaded ?? 0;
    if (offline?.downloaded !== downloaded) {
      offline = { downloaded, since: performance.now() };
    }
    return performance.now() - offline.since < offlineHoldMs;
  };
};

type ScreenHold = (awake: boolean) => void;

type ScreenAwakeHandler = { postMessage: (awake: boolean) => void };

const createNativeHold = (handler: ScreenAwakeHandler): ScreenHold => {
  let held: boolean | undefined = undefined;

  return (awake) => {
    if (awake !== held) {
      held = awake;
      handler.postMessage(awake);
    }
  };
};

const createWakeLockHold = (wakeLock: WakeLock): ScreenHold => {
  let held: WakeLockSentinel | undefined = undefined;
  let pending = false;

  const apply = async (awake: boolean): Promise<void> => {
    if (awake === (held !== undefined) || pending) {
      return;
    }
    pending = true;
    try {
      if (awake) {
        held = await wakeLock.request('screen');
        held.addEventListener('release', () => {
          held = undefined;
        });
        return;
      }
      const releasing = held;
      held = undefined;
      await releasing?.release();
    } catch {
      held = undefined;
    } finally {
      pending = false;
    }
  };

  return (awake) => {
    void apply(awake);
  };
};

type ScreenAwakeWindow = Window & {
  webkit?: { messageHandlers?: { musetricScreenAwake?: ScreenAwakeHandler } };
};

const createScreenHold = (): ScreenHold | undefined => {
  const target: ScreenAwakeWindow = window;
  const handler = target.webkit?.messageHandlers?.musetricScreenAwake;
  if (handler) {
    return createNativeHold(handler);
  }
  return 'wakeLock' in navigator
    ? createWakeLockHold(navigator.wakeLock)
    : undefined;
};

export const holdScreenWhileWorking = (queryClient: QueryClient): void => {
  const hold = createScreenHold();
  if (!hold) {
    return;
  }

  const isWorking = createIsWorking();

  const update = () => {
    const state = engine.store.get();
    const projects = queryClient.getQueryData(
      endpoints.project.list().queryKey,
    );
    hold(isPlaying(state) || isRecording(state) || isWorking(projects));
  };

  queryClient.getQueryCache().subscribe(update);
  engine.store.subscribe(
    (state) => isPlaying(state) || isRecording(state),
    update,
  );
  document.addEventListener('visibilitychange', update);
};
