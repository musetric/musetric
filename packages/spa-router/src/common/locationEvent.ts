import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { readHistoryDepth } from './historyEntry.js';
import { isHeldByGuard } from './leaveGuard.js';

const useLocationStore = create(() => ({}));

let shownDepth = 0;

export const onChangeLocation = () => {
  shownDepth = readHistoryDepth();
  useLocationStore.setState({});
};

const onPopState = () => {
  const step = readHistoryDepth() - shownDepth;
  const leave = () => {
    window.history.go(step);
  };
  if (step !== 0 && isHeldByGuard(leave)) {
    window.history.go(-step);
  } else {
    onChangeLocation();
  }
};

export const useMemoLocation = <T>(callback: () => T) => {
  const event = useLocationStore();
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/use-memo
  return useMemo(callback, [event]);
};

export const useSyncHistoryLocation = () => {
  useEffect(() => {
    shownDepth = readHistoryDepth();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
};
