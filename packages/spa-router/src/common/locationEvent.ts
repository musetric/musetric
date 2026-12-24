import { useEffect, useMemo } from 'react';
import { createStore } from 'zustand/vanilla';
import { readHistoryDepth } from './historyEntry.js';
import { askGuard } from './leaveGuard.js';
import { showLocation, useShownLocation } from './shownLocation.js';

type HeldBack = {
  act: () => void;
  depth: number;
  pressedAgain: boolean;
};

type HeldBackState = {
  held?: HeldBack;
};

const heldBackStore = createStore<HeldBackState>(() => ({}));

export const onChangeLocation = () => {
  heldBackStore.setState({ held: undefined });
  showLocation();
};

const askBeforeStep = (step: number) =>
  askGuard(() => {
    window.history.go(step);
  });

const keepReturning = (held: HeldBack, depth: number, step: number) => {
  if (step === 0) {
    heldBackStore.setState({ held: undefined });
    held.act();
    if (held.pressedAgain) {
      askBeforeStep(-1)?.();
    }
    return;
  }
  const pressedAgain = held.pressedAgain || (step < 0 && depth < held.depth);
  heldBackStore.setState({ held: { ...held, depth, pressedAgain } });
  window.history.go(-step);
};

const onPopState = () => {
  const { held } = heldBackStore.getState();
  const depth = readHistoryDepth();
  const step = depth - useShownLocation.getState().depth;
  if (held) {
    keepReturning(held, depth, step);
    return;
  }
  const act = step === 0 ? undefined : askBeforeStep(step);
  if (act) {
    heldBackStore.setState({ held: { act, depth, pressedAgain: false } });
    window.history.go(-step);
  } else {
    onChangeLocation();
  }
};

export const watchLocation = (): (() => void) => {
  onChangeLocation();
  window.addEventListener('popstate', onPopState);
  return () => {
    window.removeEventListener('popstate', onPopState);
  };
};

export const useMemoLocation = <T>(callback: () => T) => {
  const event = useShownLocation();
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/use-memo
  return useMemo(callback, [event]);
};

export const useSyncHistoryLocation = () => {
  useEffect(() => watchLocation(), []);
};
