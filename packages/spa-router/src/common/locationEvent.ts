import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { readHistoryDepth } from './historyEntry.js';
import { askGuard } from './leaveGuard.js';

type LocationState = {
  shownDepth: number;
};

const useLocationStore = create<LocationState>(() => ({ shownDepth: 0 }));

export const onChangeLocation = () => {
  useLocationStore.setState({ shownDepth: readHistoryDepth() });
};

const onPopState = () => {
  const step = readHistoryDepth() - useLocationStore.getState().shownDepth;
  const stay =
    step === 0
      ? undefined
      : askGuard(() => {
          window.history.go(step);
        });
  if (stay) {
    window.addEventListener('popstate', stay, { once: true });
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
    onChangeLocation();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
};
