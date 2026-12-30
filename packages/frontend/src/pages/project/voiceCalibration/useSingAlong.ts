import { type api } from '@musetric/api';
import { type Engine, floorSeconds, singingSeconds } from '@musetric/engine';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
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
  const left = new AbortController();
  void listening.whenStopped.then(() => {
    left.abort();
  });
  try {
    await singThrough(
      () => {
        listening.sing();
        tell({ kind: 'singing' });
      },
      AbortSignal.any([signal, left.signal]),
    );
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
  const [store] = useState(() => createStore<TurnedHandle>()(() => ({})));
  const turned = useStore(store);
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

  useEffect(
    () =>
      engine.store.subscribe(
        (state) => state.voiceLevel.inputKey,
        () => {
          handRef.current = undefined;
          store.setState({ hand: undefined });
        },
      ),
    [store],
  );

  const hold = () => {
    const { gainDb, singerGainDb } = engine.store.get().voiceLevel;
    const { hand } = store.getState();
    handRef.current = hand;
    store.setState({
      hand: undefined,
      finding: { gainDb: hand ?? gainDb, markDb: singerGainDb },
    });
  };

  const drop = () => {
    handRef.current = undefined;
    store.setState({ hand: undefined, finding: undefined });
  };

  const letGo = (found: boolean) => {
    const hand = store.getState().hand ?? (found ? undefined : handRef.current);
    if (engine.store.get().voiceLevel.singerGainDb !== undefined) {
      keepHand(hand);
    }
    store.setState({ hand, finding: undefined });
  };

  const run = async (before: Promise<void>, signal: AbortSignal) => {
    const tell = (next: SingAlongStep) => {
      if (!signal.aborted) {
        setStep(next);
      }
    };
    const end = (last: SingAlongStep) => {
      if (!signal.aborted) {
        letGo(last.kind === 'set');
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
      if (engine.store.get().routeStop?.run === 'volume') {
        drop();
        tell({ kind: 'ready' });
      } else {
        end({ kind: 'failed' });
      }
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
      letGo(false);
      setStep({ kind: 'ready' });
    },
    turn: (gainDb) => {
      const { finding } = store.getState();
      store.setState({ hand: turnHandle(gainDb, finding) });
    },
    keep: () => {
      keepHand(store.getState().hand);
    },
  };
};
