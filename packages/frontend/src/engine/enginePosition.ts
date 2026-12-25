import { type EngineState, getTrackProgress } from '@musetric/engine';
import { formatDuration } from '@musetric/utils';
import { useSyncExternalStore } from 'react';
import { engine } from './engine.js';

export const getSongFrames = (state: EngineState): number =>
  state.duration * engine.opened.sampleRate;

export const formatSongTime = (frameIndex: number): string =>
  formatDuration(frameIndex / engine.opened.sampleRate);

export type EnginePositionSelector<Value> = (
  frameIndex: number,
  state: EngineState,
) => Value;

export const getSongProgress: EnginePositionSelector<number> = (
  frameIndex,
  state,
) => getTrackProgress(frameIndex, getSongFrames(state));

const select = <Value>(selector: EnginePositionSelector<Value>): Value =>
  selector(engine.position.read(), engine.store.get());

const subscribeChange = (callback: () => void): (() => void) => {
  const unsubscribePosition = engine.position.subscribe(callback);
  const unsubscribeState = engine.store.subscribeState(callback);
  return () => {
    unsubscribePosition();
    unsubscribeState();
  };
};

export const subscribeEnginePosition = <Value>(
  selector: EnginePositionSelector<Value>,
  callback: (value: Value) => void,
): (() => void) => {
  let value = select(selector);
  return subscribeChange(() => {
    const next = select(selector);
    if (Object.is(next, value)) {
      return;
    }
    value = next;
    callback(next);
  });
};

export const useEnginePosition = <Value>(
  selector: EnginePositionSelector<Value>,
): Value =>
  useSyncExternalStore(
    subscribeChange,
    () => select(selector),
    () => select(selector),
  );

const selectClock = <Value>(selector: EnginePositionSelector<Value>): Value =>
  selector(engine.position.readClock(), engine.store.get());

export const useEngineClock = <Value>(
  selector: EnginePositionSelector<Value>,
): Value =>
  useSyncExternalStore(
    subscribeChange,
    () => selectClock(selector),
    () => selectClock(selector),
  );
