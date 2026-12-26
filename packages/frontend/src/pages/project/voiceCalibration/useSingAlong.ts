import { type api } from '@musetric/api';
import { type Engine, floorSeconds, singingSeconds } from '@musetric/engine';
import { useEffect, useRef, useState } from 'react';
import { engine } from '../../../engine/engine.js';
import { keepHand, type TurnedHandle, turnHandle } from './voiceHandle.js';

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
  | { kind: 'set'; overRoomDb: number };

type Listening = Awaited<ReturnType<Engine['voiceLevel']['listen']>>;

const measureAlong = async (
  listening: Listening,
  tell: (step: SingAlongStep) => void,
  signal: AbortSignal,
): Promise<SingAlongStep> => {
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
  return { kind: 'set', overRoomDb: measure.overFloorDb };
};

export type SingAlong = {
  step: SingAlongStep;
  turned: TurnedHandle;
  sing: () => void;
  stop: () => void;
  turn: (gainDb: number) => void;
  keep: () => void;
};

export const useSingAlong = (
  lead: api.leadLoudness.get.Response | undefined,
): SingAlong => {
  const [step, setStep] = useState<SingAlongStep>({ kind: 'ready' });
  const [turned, setTurned] = useState<TurnedHandle>({});
  const handRef = useRef<number>(undefined);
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

  const hold = () => {
    const { gainDb, singerGainDb } = engine.store.get().voiceLevel;
    setTurned({
      hand: handRef.current,
      finding: { gainDb, markDb: singerGainDb },
    });
  };

  const letGo = () => {
    if (engine.store.get().voiceLevel.singerGainDb !== undefined) {
      keepHand(handRef.current);
    }
    setTurned({ hand: handRef.current });
  };

  const run = async (before: Promise<void>, signal: AbortSignal) => {
    const tell = (next: SingAlongStep) => {
      if (!signal.aborted) {
        setStep(next);
      }
    };
    const end = (last: SingAlongStep) => {
      if (!signal.aborted) {
        letGo();
        setStep(last);
      }
    };
    await before;
    if (signal.aborted || !(await engine.microphoneAccess.use())) {
      return;
    }
    hold();
    tell({ kind: 'quiet' });
    try {
      const listening = await engine.voiceLevel.listen(lead);
      end(await measureAlong(listening, tell, signal));
    } catch (error) {
      console.error('The voice level was not measured', error);
      end({ kind: 'failed' });
    }
  };

  return {
    step,
    turned,
    sing: () => {
      const { ended, abort: earlier } = runRef.current;
      earlier.abort();
      const abort = new AbortController();
      runRef.current = { abort, ended: run(ended, abort.signal) };
    },
    stop: () => {
      runRef.current.abort.abort();
      letGo();
      setStep({ kind: 'ready' });
    },
    turn: (gainDb) => {
      handRef.current = turnHandle(gainDb, turned.finding);
      setTurned({ ...turned, hand: handRef.current });
    },
    keep: () => {
      keepHand(handRef.current);
    },
  };
};
