import { type api } from '@musetric/api';
import { type Engine, floorSeconds, singingSeconds } from '@musetric/engine';
import { useEffect, useRef, useState } from 'react';
import { engine } from '../../../engine/engine.js';

const wait = async (seconds: number, signal: AbortSignal) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, seconds * 1000);
  const end = () => {
    resolve();
  };
  signal.addEventListener('abort', end);
  if (signal.aborted) {
    end();
  }
  await promise;
  clearTimeout(timer);
  signal.removeEventListener('abort', end);
};

const singThrough = async (onSing: () => void, signal: AbortSignal) => {
  const started = !engine.store.get().transport.playing;
  try {
    if (started) {
      await engine.player.play();
    }
    await wait(floorSeconds, signal);
    onSing();
    await wait(singingSeconds, signal);
  } finally {
    if (started) {
      await engine.player.stop();
    }
  }
};

export type SingAlongStep =
  | { kind: 'ready' | 'quiet' | 'singing' | 'measuring' | 'short' | 'failed' }
  | { kind: 'set'; addedDb: number; restDb: number; overRoomDb: number };

type Listening = Awaited<ReturnType<Engine['voiceLevel']['listen']>>;

const measureAlong = async (
  listening: Listening,
  tell: (step: SingAlongStep) => void,
  signal: AbortSignal,
): Promise<SingAlongStep> => {
  const { gainDb } = engine.store.get().voiceLevel;
  try {
    await singThrough(() => {
      listening.sing();
      tell({ kind: 'singing' });
    }, signal);
  } catch (error) {
    await listening.finish();
    throw error;
  }
  tell({ kind: 'measuring' });
  const measure = await listening.finish();
  if (measure.kind === 'short') {
    return { kind: 'short' };
  }
  if (signal.aborted || !listening.keep()) {
    return { kind: 'failed' };
  }
  return {
    kind: 'set',
    addedDb: engine.store.get().voiceLevel.gainDb - gainDb,
    restDb: measure.offDb,
    overRoomDb: measure.overFloorDb,
  };
};

export type SingAlong = {
  step: SingAlongStep;
  sing: () => void;
  stop: () => void;
};

export const useSingAlong = (
  lead: api.leadLoudness.get.Response | undefined,
): SingAlong => {
  const [step, setStep] = useState<SingAlongStep>({ kind: 'ready' });
  const runRef = useRef({
    abort: new AbortController(),
    ended: Promise.resolve(),
  });

  useEffect(
    () => () => {
      runRef.current.abort.abort();
    },
    [],
  );

  const run = async (before: Promise<void>, signal: AbortSignal) => {
    const tell = (next: SingAlongStep) => {
      if (!signal.aborted) {
        setStep(next);
      }
    };
    await before;
    if (signal.aborted || !(await engine.microphoneAccess.use())) {
      return;
    }
    tell({ kind: 'quiet' });
    try {
      const listening = await engine.voiceLevel.listen(lead);
      tell(await measureAlong(listening, tell, signal));
    } catch (error) {
      console.error('The voice level was not measured', error);
      tell({ kind: 'failed' });
    }
  };

  return {
    step,
    sing: () => {
      const { ended, abort: earlier } = runRef.current;
      earlier.abort();
      const abort = new AbortController();
      runRef.current = { abort, ended: run(ended, abort.signal) };
    },
    stop: () => {
      runRef.current.abort.abort();
      setStep({ kind: 'ready' });
    },
  };
};
